/**
 * The scoring engine: a pure function of the balls bowled.
 * The server uses it to build state from stored balls and the browser uses the
 * same code to keep the scorecard live, so the two cannot disagree.
 */
import { fixtureFor, team, teamOfPlayer } from './teams.ts';
import type { Ball, Bucket, InningsState, MatchState, OverLine, Score } from './types.ts';
import { BUCKETS } from './types.ts';

const round2 = (n: number) => Math.round(n * 100) / 100;

export const formatOvers = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
export const rate = (runs: number, legalBalls: number) => (legalBalls ? round2((runs * 6) / legalBalls) : 0);
export const strikeRate = (runs: number, balls: number) => (balls ? round2((runs * 100) / balls) : 0);

export function bucketFor(runs: number): Bucket {
  return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
}
/** 10 for the right bucket, 3 for the one beside it, otherwise 0. */
export function pointsFor(bucket: Bucket, actualRuns: number): number {
  const distance = Math.abs(BUCKETS.indexOf(bucket) - BUCKETS.indexOf(bucketFor(actualRuns)));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

function newInnings(number: number, battingTeam: string, bowlingTeam: string, target: number | null): InningsState {
  const [a, b] = team(battingTeam).players;
  const line = (name: string) => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: null });
  return {
    number, battingTeam, bowlingTeam, runs: 0, wickets: 0, legalBalls: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 },
    batters: [line(a!.name), line(b!.name)], bowlers: [],
    striker: a!.name, nonStriker: b!.name, freeHit: false,
    partnerships: [{ wicket: 1, runs: 0, balls: 0, batters: [a!.name, b!.name] }],
    fallOfWickets: [], overs: [], target, closed: false,
  };
}

/** A new game. Its sides come from the league fixtures unless they are given, as they must be for a final. */
export function newMatch(matchId: string, cycle: number, oversPerInnings: number, seq = 0, previousResult: string | null = null, sides?: [string, string]): MatchState {
  const teams = sides ?? fixtureFor(cycle);
  if (!teams) throw new Error(`Game ${cycle} is a final, so its sides must be given.`);
  return {
    matchId, cycle, oversPerInnings, teams, seq,
    innings: [newInnings(1, teams[0], teams[1], null)],
    result: null, winner: null, previousResult,
  };
}

export const currentInnings = (s: MatchState): InningsState => s.innings[s.innings.length - 1]!;

/**
 * The sides of the game a ball belongs to, batting first then chasing, read from its batter and bowler.
 * So a game can be rebuilt from its balls alone, whoever played it: a final needs no points table to be replayed.
 */
export function sidesOf(b: Pick<Ball, 'innings' | 'batter' | 'bowler'>): [string, string] | undefined {
  const batting = teamOfPlayer(b.batter);
  const bowling = teamOfPlayer(b.bowler);
  if (!batting || !bowling || batting === bowling) return undefined;
  return b.innings === 1 ? [batting, bowling] : [bowling, batting];
}

/** The state the next ball is bowled in: opens the second innings, or the next game (`nextSides` when that game is a final). */
export function readyForNextBall(s: MatchState, nextSides?: [string, string]): MatchState {
  if (s.result) return newMatch(s.matchId, s.cycle + 1, s.oversPerInnings, s.seq, s.result, nextSides);
  const inn = currentInnings(s);
  if (!inn.closed) return s;
  return { ...s, innings: [...s.innings, newInnings(2, inn.bowlingTeam, inn.battingTeam, inn.runs + 1)] };
}

export function scoreOf(s: MatchState): Score {
  const inn = currentInnings(s);
  const ballsLeft = Math.max(0, s.oversPerInnings * 6 - inn.legalBalls);
  const runsNeeded = inn.target === null ? null : Math.max(0, inn.target - inn.runs);
  return {
    innings: inn.number, battingTeam: inn.battingTeam, bowlingTeam: inn.bowlingTeam,
    runs: inn.runs, wickets: inn.wickets, legalBalls: inn.legalBalls,
    overs: formatOvers(inn.legalBalls), runRate: rate(inn.runs, inn.legalBalls),
    target: inn.target, runsNeeded, ballsLeft,
    requiredRate: runsNeeded === null ? null : ballsLeft ? rate(runsNeeded, ballsLeft) : 0,
  };
}

/** Scorer's notation: "4", "•", "W", "2wd", "nb+4". */
export function markOf(b: Pick<Ball, 'runs' | 'runsBat' | 'extra' | 'wicket'>): string {
  if (b.wicket) return b.runs ? `W+${b.runs}` : 'W';
  if (b.extra) {
    const { kind, runs } = b.extra;
    if (kind === 'wide') return runs > 1 ? `${runs}wd` : 'wd';
    if (kind === 'noball') return b.runsBat ? `nb+${b.runsBat}` : 'nb';
    return `${runs}${kind === 'bye' ? 'b' : 'lb'}`;
  }
  return b.runs === 0 ? '•' : String(b.runs);
}

function dismissalText(b: Ball): string {
  const { kind, fielder } = b.wicket!;
  switch (kind) {
    case 'bowled': return `b ${b.bowler}`;
    case 'lbw': return `lbw b ${b.bowler}`;
    case 'caught': return fielder === b.bowler ? `c & b ${b.bowler}` : `c ${fielder} b ${b.bowler}`;
    case 'stumped': return `st ${fielder} b ${b.bowler}`;
    case 'run out': return `run out (${fielder})`;
  }
}

/** Apply one ball and return a new state. Moves to the next innings or game when the ball belongs to it. */
export function applyBall(prev: MatchState, b: Ball): MatchState {
  let s = prev;
  if (b.cycle !== s.cycle) s = newMatch(s.matchId, b.cycle, s.oversPerInnings, s.seq, s.result ?? s.previousResult, sidesOf(b));
  if (b.innings !== currentInnings(s).number) s = readyForNextBall(s);
  s = structuredClone(s);
  score(s, b);
  return s;
}

function score(s: MatchState, b: Ball): void {
  const inn = currentInnings(s);
  const kind = b.extra?.kind ?? null;
  const extraRuns = b.extra?.runs ?? 0;

  let over: OverLine | undefined = inn.overs.at(-1);
  if (!over || over.over !== b.over) {
    over = { over: b.over, bowler: b.bowler, runs: 0, conceded: 0, wickets: 0, marks: [], complete: false };
    inn.overs.push(over);
  }
  let bowler = inn.bowlers.find((x) => x.name === b.bowler);
  if (!bowler) {
    bowler = { name: b.bowler, legalBalls: 0, runs: 0, wickets: 0, maidens: 0, wides: 0, noBalls: 0, dots: 0 };
    inn.bowlers.push(bowler);
  }
  const batter = inn.batters.find((x) => x.name === b.batter)!;
  const stand = inn.partnerships.at(-1)!;

  // Runs. Byes and leg byes are not charged to the bowler.
  const conceded = b.runsBat + (kind === 'wide' || kind === 'noball' ? extraRuns : 0);
  inn.runs += b.runs;
  over.runs += b.runs;
  over.conceded += conceded;
  bowler.runs += conceded;
  stand.runs += b.runs;
  batter.runs += b.runsBat;
  if (b.runsBat === 4) batter.fours++;
  if (b.runsBat === 6) batter.sixes++;
  if (kind === 'wide') { inn.extras.wides += extraRuns; bowler.wides++; }
  if (kind === 'noball') { inn.extras.noBalls += extraRuns; bowler.noBalls++; }
  if (kind === 'bye') inn.extras.byes += extraRuns;
  if (kind === 'legbye') inn.extras.legByes += extraRuns;

  // Balls. A wide is not a ball faced; only legal balls move the over on.
  if (kind !== 'wide') { batter.balls++; stand.balls++; }
  if (b.legal) { inn.legalBalls++; bowler.legalBalls++; if (b.runs === 0) bowler.dots++; }
  over.marks.push(markOf(b));

  // Batters cross on odd runs actually run (the penalty run of a wide or no-ball is not run).
  const ran = kind === 'wide' ? extraRuns - 1 : kind === 'bye' || kind === 'legbye' ? extraRuns : b.runsBat;
  if (ran % 2 === 1) swapEnds(inn);

  if (b.wicket) {
    const out = inn.batters.find((x) => x.name === b.wicket!.out)!;
    out.out = true;
    out.dismissal = dismissalText(b);
    inn.wickets++;
    over.wickets++;
    if (b.wicket.kind !== 'run out') bowler.wickets++;
    inn.fallOfWickets.push({ wicket: inn.wickets, runs: inn.runs, overs: formatOvers(inn.legalBalls), player: out.name });
    const next = inn.wickets < 10 ? team(inn.battingTeam).players[inn.batters.length]!.name : null;
    const survivor = inn.striker === out.name ? inn.nonStriker : inn.striker;
    if (inn.striker === out.name) inn.striker = next; else inn.nonStriker = next;
    if (next) {
      inn.batters.push({ name: next, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: null });
      inn.partnerships.push({ wicket: inn.wickets + 1, runs: 0, balls: 0, batters: [survivor!, next] });
    }
  }

  if (b.legal && inn.legalBalls % 6 === 0) {
    over.complete = true;
    if (over.conceded === 0) bowler.maidens++;
    swapEnds(inn);
  }
  inn.freeHit = kind === 'noball' || (inn.freeHit && kind === 'wide');
  s.seq = b.seq;

  const chased = inn.target !== null && inn.runs >= inn.target;
  if (!chased && inn.wickets < 10 && inn.legalBalls < s.oversPerInnings * 6) return;
  inn.closed = true;
  if (inn.target === null) return;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (chased) {
    s.winner = inn.battingTeam;
    s.result = `${team(inn.battingTeam).name} won by ${plural(10 - inn.wickets, 'wicket')}`;
  } else if (inn.runs === inn.target - 1) {
    s.result = 'Match tied';
  } else {
    s.winner = inn.bowlingTeam;
    s.result = `${team(inn.bowlingTeam).name} won by ${plural(inn.target - 1 - inn.runs, 'run')}`;
  }
}

function swapEnds(inn: InningsState): void {
  [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
}

/** The over this ball finished, if any. An innings that ends mid-over finishes that over too. */
export function finishedOver(s: MatchState): OverLine | null {
  const inn = currentInnings(s);
  const last = inn.overs.at(-1);
  return last && (last.complete || inn.closed) ? last : null;
}

/** The next over that fans can still predict. */
export function nextOpenOver(state: MatchState): { cycle: number; innings: number; over: number } {
  const s = readyForNextBall(state);
  const inn = currentInnings(s);
  const started = inn.overs.length;
  if (started < s.oversPerInnings) return { cycle: s.cycle, innings: inn.number, over: started + 1 };
  return inn.number === 1 ? { cycle: s.cycle, innings: 2, over: 1 } : { cycle: s.cycle + 1, innings: 1, over: 1 };
}

/**
 * Whether an over can still be predicted, and which game it belongs to.
 * An over locks the moment its first ball is bowled.
 */
export function predictionWindow(state: MatchState, innings: number, over: number):
  { open: true; cycle: number } | { open: false; reason: string } {
  if (innings < 1 || innings > 2 || over < 1 || over > state.oversPerInnings) {
    return { open: false, reason: `Overs run from 1 to ${state.oversPerInnings} in innings 1 and 2.` };
  }
  const next = nextOpenOver(state);
  if (innings > next.innings || (innings === next.innings && over >= next.over)) return { open: true, cycle: next.cycle };
  return { open: false, reason: `Over ${over} of innings ${innings} has already started.` };
}
