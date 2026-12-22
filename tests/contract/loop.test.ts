/** The demo never ends. One-over games at full speed show what happens across many of them. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp, type App } from '../../src/server/app.ts';
import { loadConfig } from '../../src/server/config.ts';
import type { Ball } from '../../src/shared/types.ts';

let app: App;
let port: number;
const events: any[] = [];
beforeAll(async () => {
  app = await createApp(loadConfig({ LOG_LEVEL: 'silent', PORT: '0', HOST: '127.0.0.1', EMBEDDED_DATA_DIR: 'memory://', BALL_INTERVAL_MS: '50', OVERS_PER_INNINGS: '1', KEEP_CYCLES: '2', WEB_DIR: 'none', SIMULATOR_SEED: 'loop' }));
  port = await app.listen();
  new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`).on('message', (d) => events.push(JSON.parse(String(d))));
  while (app.match.state.cycle < 7) await new Promise((r) => setTimeout(r, 50));
});
afterAll(() => app.close());

it('keeps one rising sequence across games, sends a summary for each innings, and drops old games', async () => {
  const balls = events.filter((e) => e.type === 'ball') as Ball[];
  expect(balls.map((b) => b.seq)).toEqual(balls.map((_, i) => i + 1));
  expect(new Set(balls.map((b) => b.cycle)).size).toBeGreaterThanOrEqual(7);
  const summaries = events.filter((e) => e.type === 'innings_summary');
  expect(summaries.length).toBeGreaterThanOrEqual(11);
  expect(summaries[0].summary.highlights).toHaveLength(3);
  const res = await fetch(`http://127.0.0.1:${port}/api/matches/demo/balls?since=0`);
  const { balls: kept } = (await res.json()) as { balls: Ball[] };
  expect(kept[0]!.cycle).toBe(app.match.state.cycle - 2);
  expect(kept.map((b) => b.seq)).toEqual(kept.map((_, i) => kept[0]!.seq + i));
});
