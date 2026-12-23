/**
 * One instance's live copy of a match: the state built from its balls, and a log of
 * ready-to-send balls that serves replays from memory. Every ball enters through `ingest`,
 * whether it was bowled here or arrived over Redis, so order and completeness are checked in one place.
 */
import { applyBall, newMatch, sidesOf } from '../shared/scoring.ts';
import type { Ball, CommentarySource, MatchState } from '../shared/types.ts';
import type { Db, Row } from './db.ts';
import type { Log } from './log.ts';

interface Entry { seq: number; cycle: number; ball: Ball; json: string }

const toBall = (r: Row): Ball => ({
  type: 'ball', matchId: r.match_id, seq: r.seq, cycle: r.cycle, innings: r.innings, over: r.over_no, ball: r.ball_no,
  legal: r.legal, batter: r.batter, nonStriker: r.non_striker, bowler: r.bowler, runsBat: r.runs_bat,
  extra: r.extra_kind ? { kind: r.extra_kind, runs: r.extra_runs } : null, runs: r.runs,
  wicket: r.wicket_kind ? { kind: r.wicket_kind, out: r.player_out, fielder: r.fielder } : null,
  freeHit: r.free_hit, detail: r.detail, score: r.score,
  commentary: r.commentary, commentarySource: r.commentary_source, ts: Number(r.ts),
});

export async function insertBall(db: Db, b: Ball): Promise<void> {
  await db.query(
    `INSERT INTO balls (match_id, seq, cycle, innings, over_no, ball_no, legal, batter, non_striker, bowler, runs_bat,
       extra_kind, extra_runs, runs, wicket_kind, player_out, fielder, free_hit, detail, score, ts)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [b.matchId, b.seq, b.cycle, b.innings, b.over, b.ball, b.legal, b.batter, b.nonStriker, b.bowler, b.runsBat,
      b.extra?.kind ?? null, b.extra?.runs ?? 0, b.runs, b.wicket?.kind ?? null, b.wicket?.out ?? null, b.wicket?.fielder ?? null,
      b.freeHit, JSON.stringify(b.detail), JSON.stringify(b.score), b.ts],
  );
}

export class MatchRuntime {
  state: MatchState;
  lastBallAt = 0;
  private log: Entry[] = [];
  private listeners: ((ball: Ball, json: string, state: MatchState) => void)[] = [];
  private syncing: Promise<void> | null = null;
  private finished = new Map<number, MatchState>();

  constructor(private db: Db, readonly matchId: string, readonly title: string, overs: number, private keepCycles: number, private logger: Log) {
    this.state = newMatch(matchId, 1, overs);
  }

  get latestSeq() { return this.log.at(-1)?.seq ?? 0; }
  get oldestSeq() { return this.log[0]?.seq ?? 0; }
  /** seq of the first ball of the game now being played. */
  get gameStartSeq() { return this.log.find((e) => e.cycle === this.state.cycle)?.seq ?? this.latestSeq + 1; }
  get lastBall() { return this.log.at(-1)?.ball ?? null; }

  /**
   * The scorecard of a game whose balls are still held: the one being played, or an earlier one.
   * A finished game never changes, so it is rebuilt from its balls once and then kept.
   */
  gameState(cycle: number): MatchState | null {
    if (cycle === this.state.cycle) return this.state;
    const kept = this.finished.get(cycle);
    if (kept) return kept;
    const from = this.log.findIndex((e) => e.cycle === cycle);
    if (from < 0) return null;
    let state = newMatch(this.matchId, cycle, this.state.oversPerInnings, 0, null, sidesOf(this.log[from]!.ball));
    for (let i = from; i < this.log.length && this.log[i]!.cycle === cycle; i++) state = applyBall(state, this.log[i]!.ball);
    this.finished.set(cycle, state);
    return state;
  }
  /** Finished games that are still held, oldest first, with the time of their last ball. */
  finishedGames(): { state: MatchState; endedAt: number }[] {
    const lastBall = new Map<number, number>();
    for (const e of this.log) lastBall.set(e.cycle, e.ball.ts);
    return [...lastBall].map(([cycle, endedAt]) => ({ state: this.gameState(cycle)!, endedAt })).filter((g) => g.state.result !== null);
  }

  onBall(fn: (ball: Ball, json: string, state: MatchState) => void) { this.listeners.push(fn); }

  async load(): Promise<void> {
    const rows = await this.db.query(
      `SELECT * FROM balls WHERE match_id = $1
         AND cycle >= (SELECT COALESCE(MAX(cycle), 1) - $2::int FROM balls WHERE match_id = $1) ORDER BY seq`,
      [this.matchId, this.keepCycles],
    );
    for (const r of rows) this.append(toBall(r));
  }

  /** Accept a ball if it is the next one. A gap means a message was lost: read the missing balls from Postgres. */
  ingest(ball: Ball): void {
    if (ball.seq <= this.latestSeq) return;
    if (this.latestSeq === 0 ? ball.seq === 1 : ball.seq === this.latestSeq + 1) this.accept(ball);
    else void this.sync();
  }

  /** Catch up with Postgres. Concurrent calls share one query. */
  sync(): Promise<void> {
    this.syncing ??= (async () => {
      try {
        const rows = await this.db.query('SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq', [this.matchId, this.latestSeq]);
        for (const r of rows) if (r.seq > this.latestSeq) this.accept(toBall(r));
      } finally {
        this.syncing = null;
      }
    })();
    return this.syncing.catch((err) => this.logger.warn({ err }, 'could not catch up from the database'));
  }

  private accept(ball: Ball): void {
    const json = this.append(ball);
    for (const fn of this.listeners) fn(ball, json, this.state);
  }

  private append(ball: Ball): string {
    this.state = applyBall(this.state, ball);
    this.lastBallAt = ball.ts;
    const json = JSON.stringify(ball);
    this.log.push({ seq: ball.seq, cycle: ball.cycle, ball, json });
    const oldest = ball.cycle - this.keepCycles;
    if (this.log[0]!.cycle < oldest) {
      this.log = this.log.filter((e) => e.cycle >= oldest);
      for (const cycle of this.finished.keys()) if (cycle < oldest) this.finished.delete(cycle);
    }
    return json;
  }

  setCommentary(seq: number, text: string, source: CommentarySource): void {
    const i = this.indexAfter(seq - 1);
    const entry = this.log[i];
    if (entry?.seq !== seq) return;
    entry.ball = { ...entry.ball, commentary: text, commentarySource: source };
    entry.json = JSON.stringify(entry.ball);
  }

  /** Up to `limit` balls after `seq`, already serialized and in order. */
  after(seq: number, limit = Infinity): { seq: number; json: string }[] {
    const i = this.indexAfter(seq);
    return this.log.slice(i, i + limit);
  }

  private indexAfter(seq: number): number {
    let lo = 0;
    let hi = this.log.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.log[mid]!.seq <= seq) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
}
