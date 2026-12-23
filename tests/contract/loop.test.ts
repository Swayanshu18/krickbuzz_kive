/** The demo never ends. One-over games at full speed show what happens across a whole season and into the next. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp, type App } from '../../src/server/app.ts';
import { loadConfig } from '../../src/server/config.ts';
import { finalists, fixtureInfo, pointsTable, resultOf, titleWinner } from '../../src/shared/league.ts';
import { applyBall, newMatch } from '../../src/shared/scoring.ts';
import { team } from '../../src/shared/teams.ts';
import type { Ball, GameResult, League } from '../../src/shared/types.ts';

let app: App;
let port: number;
const events: any[] = [];
beforeAll(async () => {
  app = await createApp(loadConfig({ LOG_LEVEL: 'silent', PORT: '0', HOST: '127.0.0.1', EMBEDDED_DATA_DIR: 'memory://', BALL_INTERVAL_MS: '50', OVERS_PER_INNINGS: '1', KEEP_CYCLES: '2', WEB_DIR: 'none', SIMULATOR_SEED: 'loop' }));
  port = await app.listen();
  new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`).on('message', (d) => events.push(JSON.parse(String(d))));
  // Twelve league games and the final, until the first ball of the next season.
  while (app.match.state.cycle < 14) await new Promise((r) => setTimeout(r, 50));
});
afterAll(() => app.close());

it('keeps one rising sequence across games, sends a summary for each innings, and drops old games', async () => {
  const balls = events.filter((e) => e.type === 'ball') as Ball[];
  expect(balls.map((b) => b.seq)).toEqual(balls.map((_, i) => i + 1));
  expect(new Set(balls.map((b) => b.cycle)).size).toBeGreaterThanOrEqual(14);
  const summaries = events.filter((e) => e.type === 'innings_summary');
  expect(summaries.length).toBeGreaterThanOrEqual(25);
  expect(summaries[0].summary.highlights).toHaveLength(3);
  const res = await fetch(`http://127.0.0.1:${port}/api/matches/demo/balls?since=0`);
  const { balls: kept } = (await res.json()) as { balls: Ball[] };
  expect(kept[0]!.cycle).toBe(app.match.state.cycle - 2);
  expect(kept.map((b) => b.seq)).toEqual(kept.map((_, i) => kept[0]!.seq + i));
});

const get = async (path: string) => { const res = await fetch(`http://127.0.0.1:${port}/api/matches/demo${path}`); return { status: res.status, body: (await res.json()) as any }; };

it('keeps the result of every finished game and builds the points table from them', async () => {
  const league = (await get('/games')).body as League;
  expect(league.current).toEqual(fixtureInfo(league.current.cycle));
  expect(league.next).toEqual(fixtureInfo(league.current.cycle + 1));
  expect(league.results).toHaveLength(5);
  expect(league.results.map((r) => r.cycle)).toEqual(league.results.map((_, i) => league.results[0]!.cycle - i));
  for (const r of league.results) {
    const { season, matchNo, stage, teams } = fixtureInfo(r.cycle);
    expect(r).toMatchObject({ season, matchNo, stage, venue: team(r.teams[0]).city, quotaBalls: 6 });
    if (teams) expect(r.teams).toEqual(teams);
    expect(r.innings.map((i) => i.team)).toEqual(r.teams);
    expect(r.result).toMatch(/won by|tied/);
    expect(r.playerOfMatch?.name).toBeTruthy();
  }
  expect(league.table).toHaveLength(4);
  const played = league.table.reduce((sum, row) => sum + row.played, 0);
  // The game on now may end between reading the game number and reading the results.
  expect([league.current.matchNo - 1, league.current.matchNo]).toContain(played / 2);
  expect(league.table.reduce((sum, row) => sum + row.points, 0)).toBe(played);
  expect(league.table.map((r) => r.points)).toEqual([...league.table.map((r) => r.points)].sort((a, b) => b - a));
});

it('ends the league stage with a final between the top two, and names its winners champions', async () => {
  // The season is rebuilt from the balls a fan was sent, the way a browser would do it.
  const results: GameResult[] = [];
  let state = newMatch('demo', 1, 1);
  for (const ball of events.filter((e) => e.type === 'ball') as Ball[]) {
    state = applyBall(state, ball);
    if (state.result && results.at(-1)?.cycle !== state.cycle) results.push(resultOf(state, ball.ts));
  }
  const final = results.find((r) => r.cycle === 13)!;
  expect(final).toMatchObject({ season: 1, matchNo: 13, stage: 'final' });
  expect(final.teams).toEqual(finalists(results, 1));
  expect(pointsTable(results, 1).reduce((sum, row) => sum + row.played, 0)).toBe(24);

  // The result of the final is stored a moment after its last ball.
  let league = (await get('/games')).body as League;
  for (let i = 0; i < 40 && !league.lastSeason; i++) { await new Promise((r) => setTimeout(r, 50)); league = (await get('/games')).body; }
  expect(league.lastSeason).toEqual({ season: 1, winner: titleWinner(final) });
  expect(league.current.season).toBe(2);
});

it('opens the scorecard of a recent game, and says so when a game is too old', async () => {
  const league = (await get('/games')).body as League;
  const recent = league.results.find((r) => r.scorecard)!;
  const { status, body } = await get(`/games/${recent.cycle}`);
  expect(status).toBe(200);
  expect(body.game).toEqual({ ...recent, scorecard: undefined });
  expect(body.state).toMatchObject({ cycle: recent.cycle, teams: recent.teams, result: recent.result, winner: recent.winner });
  expect(body.state.innings.map((i: any) => [i.battingTeam, i.runs, i.wickets, i.legalBalls])).toEqual(recent.innings.map((i) => [i.team, i.runs, i.wickets, i.legalBalls]));

  // Only two old games keep their balls here, yet five results are listed.
  const old = league.results.find((r) => !r.scorecard)!;
  expect(old.cycle).toBeLessThan(recent.cycle);
  expect(await get(`/games/${old.cycle}`)).toMatchObject({ status: 404, body: { code: 'no_game' } });
  expect(await get('/games/999999')).toMatchObject({ status: 404, body: { code: 'no_game' } });
  expect(await get('/games/abc')).toMatchObject({ status: 400, body: { code: 'invalid' } });
  expect((await get(`/games/${app.match.state.cycle}`)).body.state.cycle).toBeGreaterThanOrEqual(league.current.cycle);
});
