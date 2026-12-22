import { describe, expect, it } from 'vitest';
import { applyBall, bucketFor, currentInnings, finishedOver, formatOvers, newMatch, nextOpenOver, pointsFor, predictionWindow, scoreOf } from '../../src/shared/scoring.ts';
import { team, TEAMS } from '../../src/shared/teams.ts';
import type { Ball, MatchState } from '../../src/shared/types.ts';

/** Bowl a delivery written the way a scorer would describe it. */
function bowl(s: MatchState, d: Partial<Pick<Ball, 'runsBat' | 'extra' | 'wicket' | 'bowler'>> = {}): MatchState {
  const inn = currentInnings(s);
  const legal = d.extra?.kind !== 'wide' && d.extra?.kind !== 'noball';
  const over = Math.floor(inn.legalBalls / 6) + 1;
  const attack = team(inn.bowlingTeam).players.slice(5);
  return applyBall(s, {
    type: 'ball', matchId: 'demo', seq: s.seq + 1, cycle: s.cycle, innings: inn.number, over, ball: (inn.legalBalls % 6) + 1, legal,
    batter: inn.striker!, nonStriker: inn.nonStriker!, bowler: d.bowler ?? attack[over % attack.length]!.name,
    runsBat: d.runsBat ?? 0, extra: d.extra ?? null, runs: (d.runsBat ?? 0) + (d.extra?.runs ?? 0), wicket: d.wicket ?? null,
    freeHit: false, detail: { delivery: '', shot: '', zone: null }, score: scoreOf(s), commentary: null, commentarySource: null, ts: 0,
  });
}
const start = (overs = 20) => newMatch('demo', 1, overs);
const [A, B, C] = team('MON').players.map((p) => p.name) as [string, string, string];
const bat = (s: MatchState, name: string) => currentInnings(s).batters.find((b) => b.name === name)!;

describe('overs and run rate', () => {
  it('writes overs the way a scoreboard does', () => {
    expect([0, 1, 5, 6, 27, 120].map(formatOvers)).toEqual(['0.0', '0.1', '0.5', '1.0', '4.3', '20.0']);
  });
  it('does not count wides or no-balls as legal balls', () => {
    let s = start();
    s = bowl(s, { extra: { kind: 'wide', runs: 1 } });
    s = bowl(s, { extra: { kind: 'noball', runs: 1 }, runsBat: 4 });
    s = bowl(s, { runsBat: 1 });
    expect(scoreOf(s)).toMatchObject({ runs: 7, overs: '0.1', legalBalls: 1, runRate: 42 });
  });
  it('needs six legal balls to finish an over', () => {
    let s = start();
    for (let i = 0; i < 5; i++) s = bowl(s);
    s = bowl(s, { extra: { kind: 'wide', runs: 1 } });
    expect(finishedOver(s)).toBeNull();
    s = bowl(s);
    expect(finishedOver(s)).toMatchObject({ over: 1, runs: 1, complete: true });
    expect(scoreOf(s).overs).toBe('1.0');
  });
});

describe('strike', () => {
  it('changes on odd runs and at the end of the over', () => {
    let s = bowl(start(), { runsBat: 1 });
    expect(currentInnings(s).striker).toBe(B);
    s = bowl(s, { runsBat: 2 });
    expect(currentInnings(s).striker).toBe(B);
    for (let i = 0; i < 4; i++) s = bowl(s);
    expect(currentInnings(s).striker).toBe(A);
  });
  it('does not change for the penalty run of a wide, but does when they run one more', () => {
    expect(currentInnings(bowl(start(), { extra: { kind: 'wide', runs: 1 } })).striker).toBe(A);
    expect(currentInnings(bowl(start(), { extra: { kind: 'wide', runs: 2 } })).striker).toBe(B);
  });
  it('changes on a single bye', () => {
    expect(currentInnings(bowl(start(), { extra: { kind: 'bye', runs: 1 } })).striker).toBe(B);
  });
});

describe('batters and bowlers', () => {
  it('credits runs off the bat to the batter and byes to nobody', () => {
    let s = bowl(start(), { runsBat: 4 });
    s = bowl(s, { extra: { kind: 'legbye', runs: 4 } });
    expect(bat(s, A)).toMatchObject({ runs: 4, balls: 2, fours: 1 });
    expect(currentInnings(s).bowlers[0]).toMatchObject({ runs: 4, legalBalls: 2 });
    expect(currentInnings(s).extras.legByes).toBe(4);
  });
  it('charges wides and no-balls to the bowler; a wide is not a ball faced, a no-ball is', () => {
    let s = bowl(start(), { extra: { kind: 'wide', runs: 1 } });
    s = bowl(s, { extra: { kind: 'noball', runs: 1 } });
    expect(currentInnings(s).bowlers[0]).toMatchObject({ runs: 2, wides: 1, noBalls: 1, legalBalls: 0 });
    expect(bat(s, A).balls).toBe(1);
  });
  it('counts a maiden when only byes are scored', () => {
    let s = start();
    for (let i = 0; i < 5; i++) s = bowl(s);
    s = bowl(s, { extra: { kind: 'bye', runs: 1 } });
    expect(currentInnings(s).bowlers[0]!.maidens).toBe(1);
  });
  it('brings in the next batter and credits the bowler, except for a run out', () => {
    const bowled = bowl(start(), { wicket: { kind: 'bowled', out: A, fielder: null } });
    expect(currentInnings(bowled)).toMatchObject({ wickets: 1, striker: C, nonStriker: B });
    expect(currentInnings(bowled).bowlers[0]!.wickets).toBe(1);
    const runOut = bowl(start(), { wicket: { kind: 'run out', out: A, fielder: 'Umesh Gurjar' } });
    expect(currentInnings(runOut).bowlers[0]!.wickets).toBe(0);
    expect(bat(runOut, A).dismissal).toBe('run out (Umesh Gurjar)');
  });
});

describe('innings and results', () => {
  const allOut = (s: MatchState) => {
    for (let i = 0; i < 10; i++) s = bowl(s, { wicket: { kind: 'bowled', out: currentInnings(s).striker!, fielder: null } });
    return s;
  };
  const second = (s: MatchState) => bowlSecond(s);
  // The next ball after a closed innings belongs to innings 2.
  function bowlSecond(s: MatchState, d: { runsBat?: number } = {}) {
    const inn1 = s.innings[0]!;
    const opened = { ...s, innings: [...s.innings, { ...newMatch('demo', 1, s.oversPerInnings).innings[0]!, number: 2, battingTeam: inn1.bowlingTeam, bowlingTeam: inn1.battingTeam, target: inn1.runs + 1,
      batters: team(inn1.bowlingTeam).players.slice(0, 2).map((p) => ({ name: p.name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: null })),
      striker: team(inn1.bowlingTeam).players[0]!.name, nonStriker: team(inn1.bowlingTeam).players[1]!.name }] };
    return bowl(opened, d);
  }
  it('closes the innings when ten are out', () => {
    const s = allOut(start());
    expect(currentInnings(s)).toMatchObject({ closed: true, wickets: 10 });
    expect(s.result).toBeNull();
  });
  it('wins by wickets the moment the target is passed', () => {
    let s = start(1);
    for (let i = 0; i < 6; i++) s = bowl(s, { runsBat: i === 0 ? 4 : 0 });
    expect(currentInnings(s).closed).toBe(true);
    s = bowlSecond(s, { runsBat: 6 });
    expect(s.result).toBe('Jaipur Jackals won by 10 wickets');
    expect(s.winner).toBe('JAC');
  });
  it('wins by runs, or ties', () => {
    let first = start(1);
    for (let i = 0; i < 6; i++) first = bowl(first, { runsBat: i === 0 ? 2 : 0 });
    let lose = second(first);
    let tie = bowlSecond(first, { runsBat: 2 });
    for (let i = 0; i < 5; i++) { lose = bowl(lose); tie = bowl(tie); }
    expect(lose.result).toBe('Mumbai Monsoons won by 2 runs');
    expect(tie.result).toBe('Match tied');
    expect(tie.winner).toBeNull();
  });
});

describe('predictions', () => {
  it('puts totals in the right bucket', () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketFor)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  });
  it('gives 10 for the right bucket, 3 for the one beside it and 0 otherwise', () => {
    expect([3, 8, 15].map((r) => pointsFor('0-5', r))).toEqual([10, 3, 0]);
    expect([3, 8, 15].map((r) => pointsFor('6-10', r))).toEqual([3, 10, 3]);
    expect([3, 8, 15].map((r) => pointsFor('11+', r))).toEqual([0, 3, 10]);
  });
  it('locks an over on its first ball, even a wide', () => {
    let s = start();
    expect(predictionWindow(s, 1, 1).open).toBe(true);
    s = bowl(s, { extra: { kind: 'wide', runs: 1 } });
    expect(predictionWindow(s, 1, 1).open).toBe(false);
    expect(predictionWindow(s, 1, 2)).toEqual({ open: true, cycle: 1 });
    for (let i = 0; i < 6; i++) s = bowl(s);
    expect(predictionWindow(s, 1, 2).open).toBe(true); // Over 1 is done, over 2 has not begun.
    expect(nextOpenOver(s)).toEqual({ cycle: 1, innings: 1, over: 2 });
  });
  it('refuses overs that do not exist or cannot happen any more', () => {
    let s = start();
    for (const [i, o] of [[0, 1], [3, 1], [1, 0], [1, 21]] as const) expect(predictionWindow(s, i, o).open).toBe(false);
    for (let i = 0; i < 10; i++) s = bowl(s, { wicket: { kind: 'bowled', out: currentInnings(s).striker!, fielder: null } });
    expect(predictionWindow(s, 1, 15).open).toBe(false);
    expect(predictionWindow(s, 2, 1).open).toBe(true);
  });
});

it('has squads in which every first name and surname is unique', () => {
  const parts = Object.values(TEAMS).flatMap((t) => t.players.flatMap((p) => p.name.split(' ')));
  expect(new Set(parts).size).toBe(parts.length);
  for (const t of Object.values(TEAMS)) expect([t.players.length, t.players.filter((p) => p.keeper).length]).toEqual([11, 1]);
});
