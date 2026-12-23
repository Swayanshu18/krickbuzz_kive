/**
 * The questions "Ask the match" can answer. Each one reads the match state, which is built only
 * from stored balls, and writes its own sentence. No model writes any part of an answer.
 */
import { currentInnings, formatOvers, rate, scoreOf, strikeRate } from '../../shared/scoring.ts';
import { LEAGUE_GAMES, placeOf, team } from '../../shared/teams.ts';
import type { Ball, BatterLine, BowlerLine, InningsState, MatchState } from '../../shared/types.ts';

export const QUERIES = {
  score: 'Runs, wickets and overs; wickets or overs left. Can be limited to a team or innings.',
  target: 'The target, runs needed, balls left and required rate in a chase.',
  run_rate: 'The scoring rate in runs per over.',
  result: 'Who won, or who is ahead right now, in this match.',
  previous_result: 'The result of the game played just before this one.',
  teams: 'Which two teams are playing, and which match of the season it is: a league match or the final.',
  top_scorer: 'The batter with the most runs. Can be limited to a team or innings.',
  top_bowler: 'The bowler with the most wickets, or the best figures.',
  best_strike_rate: 'The batter with the best strike rate.',
  best_economy: 'The bowler with the lowest economy rate.',
  player: 'Batting and bowling figures for one named player in this match.',
  at_crease: 'Who is batting now.',
  current_bowler: 'Who is bowling now.',
  last_ball: 'What happened on the most recent ball.',
  last_wicket: 'Who was out most recently, and how.',
  fall_of_wickets: 'The score at which each wicket fell.',
  partnership: 'The current partnership and the biggest partnership.',
  extras: 'Wides, no-balls, byes and leg byes.',
  boundaries: 'How many fours and sixes, and who hit the most.',
  over: 'Runs and wickets in one over. Needs the over number, or 0 for the over in progress, or -1 for the last completed over.',
  biggest_over: 'The over with the most runs.',
} as const;
export type QueryName = keyof typeof QUERIES;
export interface Query { name: QueryName; team?: string | null; innings?: number | null; player?: string | null; over?: number | null }

const n = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
const figures = (b: BowlerLine) => `${b.wickets}/${b.runs} in ${formatOvers(b.legalBalls)} overs`;
const batting = (b: BatterLine) => `${b.runs}${b.out ? '' : '*'} off ${n(b.balls, 'ball')}`;
const teamName = (code: string) => team(code).name;
const line = (i: InningsState) => `${teamName(i.battingTeam)} ${i.closed ? 'made' : 'are'} ${i.runs}/${i.wickets} in ${formatOvers(i.legalBalls)} overs`;

export function answerQuery(q: Query, s: MatchState, last: Ball | null): string {
  const now = currentInnings(s);
  const score = scoreOf(s);
  let scope = s.innings;
  if (q.innings) scope = scope.filter((i) => i.number === q.innings);
  if (q.team && q.name !== 'top_bowler' && q.name !== 'best_economy') scope = scope.filter((i) => i.battingTeam === q.team);
  else if (q.team) scope = scope.filter((i) => i.bowlingTeam === q.team);
  if (!scope.length) {
    return q.team ? `${teamName(q.team)} have not ${q.name === 'top_bowler' || q.name === 'best_economy' ? 'bowled' : 'batted'} yet in this match.` : 'That innings has not started yet.';
  }
  const one = scope.at(-1)!;
  const batters = scope.flatMap((i) => i.batters);
  const bowlers = scope.flatMap((i) => i.bowlers);

  switch (q.name) {
    case 'score': {
      const parts = scope.map(line);
      if (one === now && !now.closed) parts.push(`${n(10 - now.wickets, 'wicket')} and ${n(score.ballsLeft, 'ball')} left`);
      return `${parts.join('. ')}.${s.result ? ` ${s.result}.` : ''}`;
    }
    case 'target':
      if (now.target === null) return `No target yet. ${line(now)}, and this is the first innings.`;
      if (s.result) return `The target was ${now.target}. ${s.result}.`;
      return `${teamName(now.battingTeam)} need ${n(score.runsNeeded!, 'run')} from ${n(score.ballsLeft, 'ball')} to reach ${now.target}. The required rate is ${score.requiredRate!.toFixed(2)}.`;
    case 'run_rate':
      return `${scope.map((i) => `${teamName(i.battingTeam)} ${i.closed ? 'scored' : 'are scoring'} at ${rate(i.runs, i.legalBalls).toFixed(2)} runs an over`).join('. ')}.`;
    case 'result':
      if (s.result) return `${s.result}.`;
      if (now.target === null) return `It is still the first innings, so nobody is ahead yet. ${line(now)}.`;
      return `Not decided yet. ${teamName(now.battingTeam)} need ${n(score.runsNeeded!, 'run')} from ${n(score.ballsLeft, 'ball')} with ${n(10 - now.wickets, 'wicket')} in hand.`;
    case 'previous_result':
      return s.previousResult ? `In the previous game, ${s.previousResult}.` : 'There is no earlier game in the stored data.';
    case 'teams': {
      const { season, matchNo, stage } = placeOf(s.cycle);
      return `${teamName(s.teams[0])} are playing ${teamName(s.teams[1])}. It is ${stage === 'final' ? 'the final' : `match ${matchNo} of ${LEAGUE_GAMES}`} of season ${season}.`;
    }
    case 'top_scorer': {
      const best = Math.max(...batters.map((b) => b.runs));
      if (best <= 0) return 'Nobody has scored a run yet.';
      const top = batters.filter((b) => b.runs === best);
      if (top.length > 1) return `${list(top.map((b) => b.name))} are level as top scorers with ${n(best, 'run')} each.`;
      const b = top[0]!;
      const hits = [b.fours ? n(b.fours, 'four') : '', b.sixes ? n(b.sixes, 'six', 'sixes') : ''].filter(Boolean);
      return `${b.name} is the top scorer with ${batting(b)}${hits.length ? `, including ${list(hits)}` : ''}.`;
    }
    case 'top_bowler': {
      const top = [...bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
      if (!top || !top.wickets) return 'No bowler has taken a wicket yet.';
      return `${top.name} has the best figures: ${figures(top)}.`;
    }
    case 'best_strike_rate': {
      const top = batters.filter((b) => b.balls >= 10).sort((a, b) => strikeRate(b.runs, b.balls) - strikeRate(a.runs, a.balls))[0];
      return top ? `${top.name} has the best strike rate among batters who have faced 10 balls: ${strikeRate(top.runs, top.balls).toFixed(2)} (${batting(top)}).` : 'Nobody has faced 10 balls yet, so it is too early to compare strike rates.';
    }
    case 'best_economy': {
      const top = bowlers.filter((b) => b.legalBalls >= 6).sort((a, b) => rate(a.runs, a.legalBalls) - rate(b.runs, b.legalBalls))[0];
      return top ? `${top.name} has the best economy among bowlers with a full over: ${rate(top.runs, top.legalBalls).toFixed(2)} (${figures(top)}).` : 'Nobody has bowled a full over yet.';
    }
    case 'player': {
      const name = q.player!;
      const parts: string[] = [];
      for (const i of s.innings) {
        const bat = i.batters.find((b) => b.name === name);
        const bowl = i.bowlers.find((b) => b.name === name);
        if (bat) parts.push(`${name} ${bat.out ? 'made' : 'has'} ${batting(bat)} with ${n(bat.fours, 'four')} and ${n(bat.sixes, 'six', 'sixes')}, a strike rate of ${strikeRate(bat.runs, bat.balls).toFixed(2)}${bat.out ? ` (${bat.dismissal})` : i.closed ? ' (not out)' : ', and is still batting'}.`);
        if (bowl) parts.push(`${name} has bowling figures of ${figures(bowl)}, an economy of ${rate(bowl.runs, bowl.legalBalls).toFixed(2)}.`);
      }
      return parts.join(' ') || `${name} is in the side but has not batted or bowled yet.`;
    }
    case 'at_crease': {
      const names = [now.striker, now.nonStriker].filter((x) => x !== null);
      return now.closed ? `The innings is over. ${line(now)}.` : `${list(names.map((x) => `${x} (${batting(now.batters.find((b) => b.name === x)!)})`))} are batting. ${now.striker} is on strike.`;
    }
    case 'current_bowler': {
      const over = now.overs.at(-1);
      if (!over) return 'The innings has not started yet.';
      const b = now.bowlers.find((x) => x.name === over.bowler)!;
      return `${b.name} ${over.complete || now.closed ? 'bowled the last over' : 'is bowling'}: ${figures(b)}.`;
    }
    case 'last_ball':
      if (!last) return 'No balls have been bowled yet.';
      return `Over ${last.over}, ball ${last.ball}: ${last.bowler} to ${last.batter}, ${last.wicket ? `wicket (${last.wicket.kind}), ${last.wicket.out} is out` : last.extra ? `${{ wide: 'wide', noball: 'no-ball', bye: 'byes', legbye: 'leg byes' }[last.extra.kind]}, ${n(last.runs, 'run')}` : last.runs ? n(last.runs, 'run') : 'no run'}. The score is ${last.score.runs}/${last.score.wickets}.`;
    case 'last_wicket': {
      const i = [...scope].reverse().find((x) => x.fallOfWickets.length);
      const f = i?.fallOfWickets.at(-1);
      if (!i || !f) return 'No wickets have fallen yet.';
      const b = i.batters.find((x) => x.name === f.player)!;
      return `${b.name} was the last batter out: ${b.dismissal}, for ${b.runs} off ${n(b.balls, 'ball')}. The score was ${f.runs}/${f.wicket}.`;
    }
    case 'fall_of_wickets':
      return one.fallOfWickets.length ? `${teamName(one.battingTeam)}: ${one.fallOfWickets.map((f) => `${f.wicket}-${f.runs} (${f.player}, ${f.overs})`).join(', ')}.` : `${teamName(one.battingTeam)} have not lost a wicket.`;
    case 'partnership': {
      const all = scope.flatMap((i) => i.partnerships);
      const big = [...all].sort((a, b) => b.runs - a.runs)[0]!;
      const text = (p: typeof big) => `${n(p.runs, 'run')} off ${n(p.balls, 'ball')} between ${list(p.batters)}`;
      const live = now.closed ? '' : `The current partnership is ${text(now.partnerships.at(-1)!)}. `;
      return `${live}The biggest is ${text(big)}.`;
    }
    case 'extras':
      return `${scope.map(({ battingTeam, extras: e }) => `${teamName(battingTeam)} have received ${n(e.wides + e.noBalls + e.byes + e.legByes, 'extra')}: ${e.wides} from wides, ${e.noBalls} from no-balls, ${n(e.byes, 'bye')} and ${n(e.legByes, 'leg bye')}`).join('. ')}.`;
    case 'boundaries': {
      const sum = (key: 'fours' | 'sixes') => batters.reduce((t, b) => t + b[key], 0);
      const most = (key: 'fours' | 'sixes') => {
        const best = Math.max(...batters.map((b) => b[key]));
        return best ? ` (most by ${list(batters.filter((b) => b[key] === best).map((b) => b.name))}, ${best})` : '';
      };
      return `There have been ${n(sum('fours'), 'four')}${most('fours')} and ${n(sum('sixes'), 'six', 'sixes')}${most('sixes')}.`;
    }
    case 'over': {
      const wanted = q.over ?? 0;
      const over = wanted === 0 ? one.overs.at(-1) : wanted === -1 ? one.overs.filter((o) => o.complete).at(-1) : one.overs.find((o) => o.over === wanted);
      if (!over) return wanted > 0 ? `Over ${wanted} has not been bowled in this innings.` : 'No over has been completed yet in this innings.';
      return `Over ${over.over}${over.complete || one.closed ? '' : ' (in progress)'} by ${over.bowler}: ${n(over.runs, 'run')} and ${n(over.wickets, 'wicket')}, ball by ball ${over.marks.map((m) => (m === '•' ? '0' : m)).join(' ')}.`;
    }
    case 'biggest_over': {
      const all = scope.flatMap((i) => i.overs.map((o) => ({ ...o, side: i.battingTeam })));
      const big = all.sort((a, b) => b.runs - a.runs)[0];
      return big ? `Over ${big.over} of the ${teamName(big.side)} innings, bowled by ${big.bowler}, went for the most: ${n(big.runs, 'run')}.` : 'No balls have been bowled yet.';
    }
  }
}
