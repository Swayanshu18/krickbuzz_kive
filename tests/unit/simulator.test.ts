import { expect, it } from 'vitest';
import { finalists, placeOf } from '../../src/shared/league.ts';
import { applyBall, currentInnings, newMatch } from '../../src/shared/scoring.ts';
import type { GameResult } from '../../src/shared/types.ts';
import { createBall } from '../../src/server/simulator-engine.ts';
import { bowlNext, play } from '../helpers.ts';

it('plays 40 full games, three finals among them, without breaking a law of the game', () => {
  let state = newMatch('demo', 1, 20);
  const totals: number[] = [];
  const results: GameResult[] = [];
  const finals: number[] = [];
  let seq = 0;
  while (state.cycle <= 40) {
    const { ball, state: after } = bowlNext(state, 'laws', 0, results);
    if (after.cycle !== state.cycle && placeOf(after.cycle).stage === 'final') {
      finals.push(after.cycle);
      expect(after.teams).toEqual(finalists(results, placeOf(after.cycle).season));
    }
    expect(ball.seq).toBe(++seq);
    const inn = currentInnings(after);
    // The total can be rebuilt three independent ways.
    const extras = inn.extras.wides + inn.extras.noBalls + inn.extras.byes + inn.extras.legByes;
    expect(inn.batters.reduce((t, b) => t + b.runs, 0) + extras).toBe(inn.runs);
    expect(inn.overs.reduce((t, o) => t + o.runs, 0)).toBe(inn.runs);
    expect(inn.bowlers.reduce((t, b) => t + b.runs, 0) + inn.extras.byes + inn.extras.legByes).toBe(inn.runs);
    expect(inn.bowlers.reduce((t, b) => t + b.legalBalls, 0)).toBe(inn.legalBalls);
    expect(ball.score).toMatchObject({ runs: inn.runs, wickets: inn.wickets, legalBalls: inn.legalBalls });
    expect(ball.batter).not.toBe(ball.nonStriker);
    if (ball.freeHit && ball.wicket) expect(ball.wicket.kind).toBe('run out');
    if (inn.closed) {
      totals.push(inn.runs);
      for (const b of inn.bowlers) expect(b.legalBalls).toBeLessThanOrEqual(24);
      inn.overs.forEach((o, i) => i && expect(o.bowler).not.toBe(inn.overs[i - 1]!.bowler));
    }
    state = after;
  }
  expect(finals).toEqual([13, 26, 39]);
  const average = totals.reduce((a, b) => a + b, 0) / totals.length;
  expect(average).toBeGreaterThan(120);
  expect(average).toBeLessThan(210);
});

it('gives the same game after a restart: replaying stored balls rebuilds the exact state', () => {
  const { state, balls } = play(700);
  const rebuilt = JSON.parse(JSON.stringify(balls)).reduce(applyBall, newMatch('demo', 1, 20));
  expect(rebuilt).toEqual(state);
  expect(state.cycle).toBeGreaterThan(2);
  expect(createBall(rebuilt, 'test', 5).ball).toEqual(createBall(state, 'test', 5).ball);
});
