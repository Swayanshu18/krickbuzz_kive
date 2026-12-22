import { randomUUID } from 'node:crypto';
import { predictionWindow } from '../shared/scoring.ts';
import type { Bucket, LeaderboardRow, MatchState, Prediction } from '../shared/types.ts';
import type { Db, Row } from './db.ts';
import { HttpError } from './errors.ts';

const toPrediction = (r: Row): Prediction => ({
  id: r.id, cycle: r.cycle, innings: r.innings, over: r.over_no, bucket: r.bucket, points: r.points, actualRuns: r.actual_runs,
  createdAt: new Date(r.created_at).getTime(),
});

/** The scoring rule in SQL. tests/contract checks that it agrees with pointsFor() for every total. */
const POINTS = (runs: string) => `CASE abs(array_position(ARRAY['0-5','6-10','11+'], p.bucket)
  - CASE WHEN ${runs} <= 5 THEN 1 WHEN ${runs} <= 10 THEN 2 ELSE 3 END) WHEN 0 THEN 10 WHEN 1 THEN 3 ELSE 0 END`;

export class Predictions {
  private board = new Map<string, { rows: LeaderboardRow[]; at: number }>();
  constructor(private db: Db) {}

  async create(state: MatchState, userId: string, input: { innings: number; over: number; bucket: Bucket }): Promise<Prediction> {
    const { matchId } = state;
    const window = predictionWindow(state, input.innings, input.over);
    if (!window.open) throw new HttpError(409, 'over_locked', window.reason);
    // The database has the last word. NOT EXISTS closes the gap if the over began on another instance
    // a moment ago, and the unique key turns a second prediction into no row.
    const rows = await this.db.query(
      `INSERT INTO predictions (id, match_id, user_id, cycle, innings, over_no, bucket)
       SELECT $1::uuid, $2::text, $3::uuid, $4::int, $5::smallint, $6::smallint, $7::text
       WHERE NOT EXISTS (SELECT 1 FROM balls WHERE match_id = $2 AND (cycle, innings, over_no) >= ($4::int, $5::int, $6::int))
       ON CONFLICT (match_id, user_id, cycle, innings, over_no) DO NOTHING
       RETURNING *`,
      [randomUUID(), matchId, userId, window.cycle, input.innings, input.over, input.bucket],
    );
    if (rows[0]) {
      return toPrediction(rows[0]);
    }
    const [existing] = await this.db.query(
      'SELECT * FROM predictions WHERE match_id = $1 AND user_id = $2 AND cycle = $3 AND innings = $4 AND over_no = $5',
      [matchId, userId, window.cycle, input.innings, input.over],
    );
    if (existing) throw new HttpError(409, 'already_predicted', `You already predicted ${existing.bucket} for over ${input.over}.`, { prediction: toPrediction(existing) });
    throw new HttpError(409, 'over_locked', `Over ${input.over} of innings ${input.innings} has already started.`);
  }

  async mine(matchId: string, userId: string): Promise<{ predictions: Prediction[]; points: number }> {
    const [rows, [total]] = await Promise.all([
      this.db.query('SELECT * FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY cycle DESC, innings DESC, over_no DESC LIMIT 40', [matchId, userId]),
      this.db.query('SELECT COALESCE(SUM(points), 0)::int AS points FROM predictions WHERE match_id = $1 AND user_id = $2', [matchId, userId]),
    ]);
    return { predictions: rows.map(toPrediction), points: total!.points };
  }

  /** Score one over. `points IS NULL` means running it twice cannot award points twice. */
  async settleOver(o: { matchId: string; cycle: number; innings: number; over: number; runs: number }): Promise<number> {
    const rows = await this.db.query(
      `UPDATE predictions p SET points = ${POINTS('$5::int')}, actual_runs = $5::int
       WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_no = $4 AND points IS NULL RETURNING 1 AS ok`,
      [o.matchId, o.cycle, o.innings, o.over, o.runs],
    );
    this.board.delete(o.matchId);
    return rows.length;
  }

  /** Overs that were never bowled because the innings ended early score 0. */
  async closeInnings(matchId: string, cycle: number, innings: number): Promise<void> {
    await this.db.query('UPDATE predictions SET points = 0 WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND points IS NULL', [matchId, cycle, innings]);
    this.board.delete(matchId);
  }

  /** After a crash or a change of leader: score every finished over that was missed. */
  async recover(state: MatchState): Promise<void> {
    const { matchId, cycle } = state;
    const inn = state.innings.at(-1)!;
    const lastOver = inn.overs.at(-1);
    const inProgress = lastOver && !lastOver.complete && !inn.closed ? lastOver.over : -1;
    await this.db.query(
      `UPDATE predictions p SET points = ${POINTS('o.runs')}, actual_runs = o.runs
       FROM (SELECT cycle, innings, over_no, SUM(runs)::int AS runs FROM balls WHERE match_id = $1 GROUP BY 1, 2, 3) o
       WHERE p.match_id = $1 AND p.points IS NULL AND p.cycle = o.cycle AND p.innings = o.innings AND p.over_no = o.over_no
         AND NOT (o.cycle = $2 AND o.innings = $3 AND o.over_no = $4)`,
      [matchId, cycle, inn.number, inProgress],
    );
    await this.db.query('UPDATE predictions SET points = 0 WHERE match_id = $1 AND points IS NULL AND (cycle < $2 OR (cycle = $2 AND innings < $3))', [matchId, cycle, inn.number]);
    this.board.delete(matchId);
  }

  /** Cached briefly, so everyone opening the leaderboard at the end of an over costs one query. */
  async leaderboard(matchId: string): Promise<LeaderboardRow[]> {
    const cached = this.board.get(matchId);
    if (cached && Date.now() - cached.at < 1000) return cached.rows;
    const rows = await this.db.query(
      `SELECT u.id, u.name, COALESCE(SUM(p.points), 0)::int AS points, COUNT(*) FILTER (WHERE p.points = 10)::int AS exact,
         COUNT(*) FILTER (WHERE p.points = 3)::int AS near, COUNT(*)::int AS predictions
       FROM predictions p JOIN users u ON u.id = p.user_id WHERE p.match_id = $1
       GROUP BY u.id, u.name ORDER BY points DESC, exact DESC, MIN(p.created_at) LIMIT 50`,
      [matchId],
    );
    let rank = 0;
    const board = rows.map((r, i): LeaderboardRow => {
      if (i === 0 || r.points !== rows[i - 1]!.points) rank = i + 1; // Equal points share a rank.
      return { rank, userId: r.id, name: r.name, points: r.points, exact: r.exact, near: r.near, predictions: r.predictions };
    });
    this.board.set(matchId, { rows: board, at: Date.now() });
    return board;
  }
}
