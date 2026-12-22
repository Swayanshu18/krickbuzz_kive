import { newMatch } from '../src/shared/scoring.ts';
import type { Ball, MatchState } from '../src/shared/types.ts';
import { createBall } from '../src/server/simulator-engine.ts';

export function play(count: number, { seed = 'test', overs = 20 } = {}): { state: MatchState; balls: Ball[] } {
  let state = newMatch('demo', 1, overs);
  const balls: Ball[] = [];
  for (let i = 0; i < count; i++) {
    const next = createBall(state, seed, 1000 + i);
    state = next.state;
    balls.push(next.ball);
  }
  return { state, balls };
}
/** Play until a condition holds. */
export function playUntil(done: (s: MatchState) => boolean, seed = 'test') {
  let state = newMatch('demo', 1, 20);
  const balls: Ball[] = [];
  while (!done(state)) {
    const next = createBall(state, seed, 1000 + balls.length);
    state = next.state;
    balls.push(next.ball);
    if (balls.length > 5000) throw new Error('condition never met');
  }
  return { state, balls, last: balls.at(-1) ?? null };
}
