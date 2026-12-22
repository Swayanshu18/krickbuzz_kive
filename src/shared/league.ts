/**
 * The league around the endless demo: seasons, results, the points table and the player of the match.
 * All of it is worked out from match states, with no clock and no database, so the server and the browser agree.
 */
import { formatOvers, rate, strikeRate } from './scoring.ts';
import { fixtureFor, team, TEAMS } from './teams.ts';
import type { BatterLine, BowlerLine, FixtureInfo, GameResult, MatchState, TableRow } from './types.ts';

/** Every pair of teams meets twice in a season, once at each ground. */
export const SEASON_GAMES = 12;

/** Where a game sits in the league. The side batting first is at home. */
export function fixtureInfo(cycle: number): FixtureInfo {
  const teams = fixtureFor(cycle);
  return {
    cycle, teams, venue: team(teams[0]).city, of: SEASON_GAMES,
    season: Math.floor((cycle - 1) / SEASON_GAMES) + 1,
    matchNo: ((cycle - 1) % SEASON_GAMES) + 1,
  };
}
/** The first game of the season that `cycle` belongs to. */
export const seasonStart = (cycle: number) => cycle - fixtureInfo(cycle).matchNo + 1;

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

/**
 * The player who did most to decide the game. Runs and wickets count most; scoring quickly, bowling
 * tightly and being on the winning side count a little. The same balls always give the same player.
 */
export function playerOfMatch(state: MatchState): GameResult['playerOfMatch'] {
  const players = new Map<string, { name: string; team: string; bat?: BatterLine; bowl?: BowlerLine }>();
  const entry = (name: string, code: string) => players.get(name) ?? players.set(name, { name, team: code }).get(name)!;
  for (const inn of state.innings) {
    for (const b of inn.batters) entry(b.name, inn.battingTeam).bat = b;
    for (const b of inn.bowlers) entry(b.name, inn.bowlingTeam).bowl = b;
  }
  let best: { points: number; player: { name: string; team: string; bat?: BatterLine; bowl?: BowlerLine } } | null = null;
  for (const player of players.values()) {
    const { bat, bowl } = player;
    let points = 0;
    if (bat && bat.balls > 0) {
      points += bat.runs + bat.fours + 2 * bat.sixes + (bat.runs >= 50 ? 8 : 0);
      if (bat.balls >= 10) points += clamp((strikeRate(bat.runs, bat.balls) - 130) / 10, -8, 12);
    }
    if (bowl && bowl.legalBalls > 0) {
      points += 22 * bowl.wickets + 6 * bowl.maidens + (bowl.wickets >= 3 ? 8 : 0);
      if (bowl.legalBalls >= 12) points += clamp((8.5 - rate(bowl.runs, bowl.legalBalls)) * 3, -10, 14);
    }
    if (player.team === state.winner) points *= 1.2;
    if (!best || points > best.points) best = { points, player };
  }
  if (!best || best.points <= 0) return null;
  const { name, team: code, bat, bowl } = best.player;
  const batting = bat && bat.balls > 0 ? `${bat.runs}${bat.out ? '' : '*'} (${bat.balls})` : null;
  const bowling = bowl && bowl.legalBalls > 0 ? `${bowl.wickets}/${bowl.runs} (${formatOvers(bowl.legalBalls)})` : null;
  const showBatting = batting !== null && (bat!.runs >= 20 || bowling === null || bowl!.wickets === 0);
  const showBowling = bowling !== null && (bowl!.wickets > 0 || !showBatting);
  return { name, team: code, line: [showBatting ? batting : null, showBowling ? bowling : null].filter(Boolean).join(' and ') };
}

/** The record of a finished game: small enough to keep long after its balls are gone. */
export function resultOf(state: MatchState, endedAt: number): GameResult {
  if (!state.result) throw new Error('This game has not finished.');
  const { season, matchNo, venue } = fixtureInfo(state.cycle);
  return {
    cycle: state.cycle, season, matchNo, venue, teams: state.teams, quotaBalls: state.oversPerInnings * 6,
    innings: state.innings.map((i) => ({ team: i.battingTeam, runs: i.runs, wickets: i.wickets, legalBalls: i.legalBalls })),
    result: state.result, winner: state.winner, playerOfMatch: playerOfMatch(state), endedAt,
  };
}

/**
 * The points table for one season: 2 points for a win, 1 each for a tie.
 * Net run rate is runs per over scored minus runs per over conceded; a side bowled out is charged its full overs.
 */
export function pointsTable(results: GameResult[], season: number): TableRow[] {
  const rows = new Map(Object.keys(TEAMS).map((code) => [code, { code, played: 0, won: 0, lost: 0, tied: 0, points: 0, runsFor: 0, ballsFor: 0, runsAgainst: 0, ballsAgainst: 0 }]));
  for (const game of results) {
    if (game.season !== season) continue;
    for (const code of game.teams) {
      const row = rows.get(code)!;
      row.played++;
      if (game.winner === null) { row.tied++; row.points += 1; }
      else if (game.winner === code) { row.won++; row.points += 2; }
      else row.lost++;
    }
    for (const inn of game.innings) {
      const balls = inn.wickets >= 10 ? game.quotaBalls : inn.legalBalls;
      const batting = rows.get(inn.team)!;
      const bowling = rows.get(game.teams.find((code) => code !== inn.team)!)!;
      batting.runsFor += inn.runs; batting.ballsFor += balls;
      bowling.runsAgainst += inn.runs; bowling.ballsAgainst += balls;
    }
  }
  const perOver = (runs: number, balls: number) => (balls ? (runs * 6) / balls : 0);
  return [...rows.values()]
    .map(({ runsFor, ballsFor, runsAgainst, ballsAgainst, ...row }) => ({ ...row, nrr: Math.round((perOver(runsFor, ballsFor) - perOver(runsAgainst, ballsAgainst)) * 1000) / 1000 }))
    .sort((a, b) => b.points - a.points || b.nrr - a.nrr || b.won - a.won || team(a.code).name.localeCompare(team(b.code).name));
}

/** The side that topped a season, once all of its games are in. */
export function seasonWinner(results: GameResult[], season: number): string | null {
  if (results.filter((r) => r.season === season).length < SEASON_GAMES) return null;
  return pointsTable(results, season)[0]?.code ?? null;
}
