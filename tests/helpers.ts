import { finalists, placeOf, resultOf } from '../src/shared/league.ts';
import { newMatch } from '../src/shared/scoring.ts';
import { fixtureFor } from '../src/shared/teams.ts';
import type { Ball, GameResult, MatchState } from '../src/shared/types.ts';
import { createBall } from '../src/server/simulator-engine.ts';

/**
 * Bowl one ball the way the server does: when it opens a final, the sides are the top two of the results so far.
 * `results` collects each game as it finishes.
 */
export function bowlNext(state: MatchState, seed: string, now: number, results: GameResult[]): { ball: Ball; state: MatchState } {
  const opensFinal = state.result !== null && fixtureFor(state.cycle + 1) === null;
  const next = createBall(state, seed, now, undefined, opensFinal ? finalists(results, placeOf(state.cycle).season) : undefined);
  if (next.state.result) results.push(resultOf(next.state, now));
  return next;
}

export function play(count: number, { seed = 'test', overs = 20 } = {}): { state: MatchState; balls: Ball[] } {
  let state = newMatch('demo', 1, overs);
  const balls: Ball[] = [];
  const results: GameResult[] = [];
  for (let i = 0; i < count; i++) {
    const next = bowlNext(state, seed, 1000 + i, results);
    state = next.state;
    balls.push(next.ball);
  }
  return { state, balls };
}
/** Play until a condition holds. */
export function playUntil(done: (s: MatchState) => boolean, seed = 'test') {
  let state = newMatch('demo', 1, 20);
  const balls: Ball[] = [];
  const results: GameResult[] = [];
  while (!done(state)) {
    const next = bowlNext(state, seed, 1000 + balls.length, results);
    state = next.state;
    balls.push(next.ball);
    if (balls.length > 5000) throw new Error('condition never met');
  }
  return { state, balls, last: balls.at(-1) ?? null };
}
