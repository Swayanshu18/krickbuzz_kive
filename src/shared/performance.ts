/** How each team has done in this game, worked out from the match state alone, so it also works offline. */
import { formatOvers, rate } from './scoring.ts';
import type { BatterLine, BowlerLine, InningsState, MatchState } from './types.ts';

export interface TeamPerformance {
  code: string;
  /** null until the team bats. */
  innings: InningsState | null;
  overs: string;
  runRate: number;
  fours: number;
  sixes: number;
  dots: number;
  /** Share of legal balls that brought no run, 0-100. */
  dotPercent: number;
  extras: number;
  bestStand: { runs: number; balls: number; batters: [string, string] } | null;
  topBatter: BatterLine | null;
  /** This team's best bowler, which is known once the other side has batted. */
  topBowler: BowlerLine | null;
  phases: { label: string; runs: number; wickets: number }[];
}

const sum = <T>(items: T[], of: (item: T) => number) => items.reduce((total, item) => total + of(item), 0);

/** Parts of a T20 innings. They mean nothing in a shorter game. */
const PHASES = [['Overs 1-6', 1, 6], ['Overs 7-15', 7, 15], ['Overs 16-20', 16, 20]] as const;

export function performanceOf(state: MatchState, code: string): TeamPerformance {
  const innings = state.innings.find((i) => i.battingTeam === code) ?? null;
  const fielding = state.innings.find((i) => i.bowlingTeam === code) ?? null;
  const dots = sum(innings?.bowlers ?? [], (b) => b.dots);
  const best = <T>(items: T[], better: (a: T, b: T) => number): T | null => [...items].sort(better)[0] ?? null;
  const stand = best(innings?.partnerships ?? [], (a, b) => b.runs - a.runs);
  return {
    code, innings,
    overs: formatOvers(innings?.legalBalls ?? 0),
    runRate: rate(innings?.runs ?? 0, innings?.legalBalls ?? 0),
    fours: sum(innings?.batters ?? [], (b) => b.fours),
    sixes: sum(innings?.batters ?? [], (b) => b.sixes),
    dots,
    dotPercent: innings?.legalBalls ? Math.round((dots * 100) / innings.legalBalls) : 0,
    extras: innings ? innings.extras.wides + innings.extras.noBalls + innings.extras.byes + innings.extras.legByes : 0,
    bestStand: stand && stand.runs > 0 ? stand : null,
    topBatter: best((innings?.batters ?? []).filter((b) => b.balls > 0), (a, b) => b.runs - a.runs || a.balls - b.balls),
    topBowler: best((fielding?.bowlers ?? []).filter((b) => b.legalBalls > 0), (a, b) => b.wickets - a.wickets || a.runs - b.runs),
    phases: state.oversPerInnings !== 20 ? [] : PHASES
      .map(([label, from, to]) => ({ label, overs: (innings?.overs ?? []).filter((o) => o.over >= from && o.over <= to) }))
      .filter((p) => p.overs.length > 0)
      .map((p) => ({ label: p.label, runs: sum(p.overs, (o) => o.runs), wickets: sum(p.overs, (o) => o.wickets) })),
  };
}

/** Runs on the board at the end of each over, starting from 0. The over in progress is the last point. */
export function runsByOver(innings: InningsState): number[] {
  let total = 0;
  return [0, ...innings.overs.map((o) => (total += o.runs))];
}

/** Both teams after the same number of completed overs, once the second team has finished one. */
export function sameStage(state: MatchState): { overs: number; first: string; second: string; lead: number } | null {
  const [a, b] = state.innings;
  const overs = b?.overs.filter((o) => o.complete).length ?? 0;
  if (!a || !b || !overs || a.overs.length < overs) return null;
  const at = (inn: InningsState) => ({ runs: sum(inn.overs.slice(0, overs), (o) => o.runs), wickets: sum(inn.overs.slice(0, overs), (o) => o.wickets) });
  const [x, y] = [at(a), at(b)];
  return { overs, first: `${x.runs}/${x.wickets}`, second: `${y.runs}/${y.wickets}`, lead: y.runs - x.runs };
}
