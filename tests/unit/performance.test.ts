import { expect, it } from 'vitest';
import { performanceOf, runsByOver, sameStage } from '../../src/shared/performance.ts';
import { applyBall, newMatch } from '../../src/shared/scoring.ts';
import { createBall } from '../../src/server/simulator-engine.ts';
import type { Ball, MatchState } from '../../src/shared/types.ts';

/** A whole game, with the state after every ball. */
function game() {
  let state: MatchState = newMatch('demo', 1, 20);
  const balls: Ball[] = [];
  const states: MatchState[] = [];
  while (!state.result) { const { ball } = createBall(state, 'performance', 0); state = applyBall(state, ball); balls.push(ball); states.push(state); }
  return { state, balls, states };
}
const { state, balls, states } = game();
const total = (list: Ball[], of: (b: Ball) => number) => list.reduce((t, b) => t + of(b), 0);

it('agrees with the balls that were bowled', () => {
  for (const [i, code] of state.teams.entries()) {
    const mine = balls.filter((b) => b.score.battingTeam === code);
    const p = performanceOf(state, code);
    expect(p.innings!.runs).toBe(total(mine, (b) => b.runs));
    expect(p.fours).toBe(mine.filter((b) => b.runsBat === 4).length);
    expect(p.sixes).toBe(mine.filter((b) => b.runsBat === 6).length);
    expect(p.extras).toBe(total(mine, (b) => b.extra?.runs ?? 0));
    expect(p.dots).toBe(mine.filter((b) => b.legal && b.runs === 0).length);
    expect(total(mine, (b) => b.runs)).toBe(p.phases.reduce((t, x) => t + x.runs, 0));
    expect(p.phases.reduce((t, x) => t + x.wickets, 0)).toBe(p.innings!.wickets);
    expect(p.topBatter!.runs).toBe(Math.max(...p.innings!.batters.map((b) => b.runs)));
    expect(state.innings[1 - i]!.bowlers).toContain(p.topBowler);
    expect(runsByOver(p.innings!).at(-1)).toBe(p.innings!.runs);
  }
});

it('says a team is yet to bat, and compares only completed overs', () => {
  const early = states[3]!;
  expect(performanceOf(early, early.teams[1])).toMatchObject({ innings: null, topBatter: null, runRate: 0, phases: [] });
  expect(performanceOf(early, early.teams[1]).topBowler).not.toBeNull();
  expect(sameStage(early)).toBeNull();
  const i = states.findIndex((s) => s.innings[1]?.overs[2]?.complete);
  const stage = sameStage(states[i]!)!;
  const upTo = (innings: number) => total(balls.filter((b) => b.innings === innings && b.over <= 3), (b) => b.runs);
  expect(stage).toMatchObject({ overs: 3, lead: upTo(2) - upTo(1) });
});
