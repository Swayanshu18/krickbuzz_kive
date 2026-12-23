/** Decides what happens on the next ball. Pure: the same state and seed always give the same ball. */
import { currentInnings, readyForNextBall, applyBall, scoreOf } from '../shared/scoring.ts';
import { team } from '../shared/teams.ts';
import type { Ball, ExtraKind, InningsState, MatchState, Player, WicketKind } from '../shared/types.ts';

export type ForcedOutcome = 'dot' | 'single' | 'four' | 'six' | 'wicket' | 'wide' | 'noball';

export function createRng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(rng: () => number, items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;
function weighted<K extends string>(rng: () => number, weights: Record<K, number>): K {
  const entries = Object.entries(weights) as [K, number][];
  let r = rng() * entries.reduce((sum, [, w]) => sum + w, 0);
  for (const [k, w] of entries) if ((r -= w) < 0) return k;
  return entries[0]![0];
}

const PACE = ['a good-length ball', 'a yorker', 'a short ball', 'a full ball', 'a slower ball'];
const SPIN = ['a flighted ball', 'a quicker one', 'a turning ball', 'a full ball', 'a drifting ball'];
const ZONES = ['cover', 'point', 'mid-wicket', 'long-on', 'long-off', 'fine leg', 'square leg', 'third man'];
const SHOTS = {
  dot: ['defends', 'plays and misses', 'finds the fielder', 'leaves it'],
  run: ['works it away', 'pushes', 'nudges', 'drives', 'cuts'],
  four: ['drives', 'cuts', 'pulls', 'sweeps', 'flicks'],
  six: ['lofts', 'pulls', 'slog-sweeps', 'launches'],
};

/** No bowler bowls two overs running or exceeds the quota; keeping quotas level avoids a dead end. */
export function chooseBowler(inn: InningsState, oversPerInnings: number, rng: () => number): Player {
  const quota = Math.ceil(oversPerInnings / 5);
  const previous = inn.overs.at(-1)?.bowler;
  const options = team(inn.bowlingTeam).players
    .filter((x) => x.bowl > 0)
    .map((player) => ({ player, left: quota - inn.overs.filter((o) => o.bowler === player.name).length }))
    .filter((x) => x.left > 0 && x.player.name !== previous);
  const most = Math.max(...options.map((x) => x.left));
  return pick(rng, options.filter((x) => x.left === most)).player;
}

function outcomeWeights(s: MatchState, inn: InningsState, batter: Player, bowler: Player) {
  const over = Math.floor(inn.legalBalls / 6) / s.oversPerInnings;
  const skill = (batter.bat - bowler.bowl * 0.55 - 25) / 100;
  let aggression = over < 0.3 ? 1.1 : over > 0.78 ? 1.45 : 0.9;
  const { requiredRate } = scoreOf(s);
  if (requiredRate !== null) aggression *= Math.min(1.35, Math.max(0.75, requiredRate / 8.5));
  return {
    dot: 0.34 - skill * 0.12,
    one: 0.36, two: 0.065, three: 0.004,
    four: Math.max(0.02, (0.105 + skill * 0.09) * aggression),
    six: Math.max(0.006, (0.042 + skill * 0.08) * aggression),
    wicket: Math.max(0.018, (0.046 - skill * 0.05) * (0.6 + aggression * 0.4)),
    wide: 0.034, noball: 0.006, bye: 0.004, legbye: 0.01,
  };
}

/** Bowl the next ball. `nextSides` is needed only when that ball opens a final, whose sides are not in the fixtures. */
export function createBall(state: MatchState, seed: string, now: number, forced?: ForcedOutcome, nextSides?: [string, string]): { ball: Ball; state: MatchState } {
  const s = readyForNextBall(state, nextSides);
  const inn = currentInnings(s);
  const seq = s.seq + 1;
  const rng = createRng(`${seed}:${s.cycle}:${seq}`);
  const over = Math.floor(inn.legalBalls / 6) + 1;
  const current = inn.overs.at(-1);
  const fielding = team(inn.bowlingTeam).players;
  const bowler = current && current.over === over
    ? fielding.find((x) => x.name === current.bowler)!
    : chooseBowler(inn, s.oversPerInnings, rng);
  const batter = team(inn.battingTeam).players.find((x) => x.name === inn.striker)!;

  const alias = { single: 'one' } as const;
  let outcome = forced
    ? (forced === 'single' ? alias.single : forced)
    : weighted(rng, outcomeWeights(s, inn, batter, bowler));

  let runsBat = 0;
  let extra: Ball['extra'] = null;
  let wicket: Ball['wicket'] = null;
  let shot: string;
  let zone: string | null = pick(rng, ZONES);
  const delivery = pick(rng, bowler.style === 'spin' ? SPIN : PACE);
  const addExtra = (kind: ExtraKind, runs: number) => { extra = { kind, runs }; };

  if (outcome === 'wicket') {
    let kind = weighted<WicketKind>(rng, {
      caught: 0.58, bowled: 0.2, lbw: 0.1, 'run out': 0.07, stumped: bowler.style === 'spin' ? 0.05 : 0,
    });
    if (inn.freeHit) kind = 'run out'; // Only a run out counts on a free hit.
    const keeper = fielding.find((x) => x.keeper)!;
    const fielder = kind === 'bowled' || kind === 'lbw' ? null : kind === 'stumped' ? keeper.name : pick(rng, fielding).name;
    wicket = { kind, out: batter.name, fielder };
    shot = kind === 'caught' ? 'goes for the big shot' : kind === 'run out' ? 'sets off for a run' : 'misses';
    if (kind !== 'caught' || fielder === keeper.name || fielder === bowler.name) zone = null;
  } else if (outcome === 'four') { runsBat = 4; shot = pick(rng, SHOTS.four); }
  else if (outcome === 'six') { runsBat = 6; shot = pick(rng, SHOTS.six); }
  else if (outcome === 'one' || outcome === 'two' || outcome === 'three') {
    runsBat = { one: 1, two: 2, three: 3 }[outcome];
    shot = pick(rng, SHOTS.run);
  } else if (outcome === 'wide') { addExtra('wide', rng() < 0.08 ? 2 : 1); shot = 'lets it go'; zone = null; }
  else if (outcome === 'noball') {
    addExtra('noball', 1);
    runsBat = pick(rng, [0, 0, 1, 4]);
    shot = runsBat ? pick(rng, SHOTS.run) : 'misses';
    if (!runsBat) zone = null;
  } else if (outcome === 'bye' || outcome === 'legbye') { addExtra(outcome, rng() < 0.15 ? 4 : 1); shot = 'misses'; zone = null; }
  else { shot = pick(rng, SHOTS.dot); if (shot !== 'finds the fielder') zone = null; }

  const extraRuns = (extra as Ball['extra'])?.runs ?? 0;
  const kind = (extra as Ball['extra'])?.kind;
  const ball: Ball = {
    type: 'ball', matchId: s.matchId, seq, cycle: s.cycle, innings: inn.number, over, ball: (inn.legalBalls % 6) + 1,
    legal: kind !== 'wide' && kind !== 'noball',
    batter: batter.name, nonStriker: inn.nonStriker!, bowler: bowler.name,
    runsBat, extra, runs: runsBat + extraRuns, wicket, freeHit: inn.freeHit,
    detail: { delivery, shot, zone }, score: scoreOf(s), commentary: null, commentarySource: null, ts: now,
  };
  const after = applyBall(s, ball);
  ball.score = scoreOf(after);
  return { ball, state: after };
}
