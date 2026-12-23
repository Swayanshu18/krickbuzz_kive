import { describe, expect, it } from 'vitest';
import { champion, finalists, fixtureInfo, fixtureOf, LEAGUE_GAMES, playerOfMatch, pointsTable, resultOf, seasonStart, SEASON_GAMES, titleWinner } from '../../src/shared/league.ts';
import { applyBall, newMatch, sidesOf } from '../../src/shared/scoring.ts';
import { TEAMS, team } from '../../src/shared/teams.ts';
import type { Ball, GameResult } from '../../src/shared/types.ts';
import { silentLog } from '../../src/server/log.ts';
import { MatchRuntime } from '../../src/server/match-runtime.ts';
import { createBall } from '../../src/server/simulator-engine.ts';
import { bowlNext, playUntil } from '../helpers.ts';

/** A finished game. A final has no fixed sides, so they are given. */
const game = (cycle: number, first: [number, number, number], second: [number, number, number], winner: string | null, sides?: [string, string]): GameResult => {
  const { season, matchNo, stage } = fixtureInfo(cycle);
  const teams = sides ?? fixtureInfo(cycle).teams!;
  return {
    cycle, season, matchNo, stage, venue: team(teams[0]).city, teams, quotaBalls: 120,
    innings: [first, second].map(([runs, wickets, legalBalls], i) => ({ team: teams[i]!, runs, wickets, legalBalls })),
    result: winner ? `${team(winner).name} won` : 'Match tied', winner, playerOfMatch: null, endedAt: cycle,
  };
};
const leagueStage = Array.from({ length: LEAGUE_GAMES }, (_, i) => fixtureInfo(i + 1) as { cycle: number; teams: [string, string]; venue: string });

describe('fixtures', () => {
  it('numbers games within a season: twelve league games, then the final', () => {
    expect([LEAGUE_GAMES, SEASON_GAMES]).toEqual([12, 13]);
    expect(fixtureInfo(1)).toMatchObject({ season: 1, matchNo: 1, of: 12, stage: 'league' });
    expect(fixtureInfo(12)).toMatchObject({ season: 1, matchNo: 12, stage: 'league' });
    expect(fixtureInfo(13)).toMatchObject({ season: 1, matchNo: 13, stage: 'final' });
    expect(fixtureInfo(14)).toMatchObject({ season: 2, matchNo: 1, stage: 'league', teams: fixtureInfo(1).teams });
    expect(fixtureInfo(30)).toMatchObject({ season: 3, matchNo: 4 });
    expect(seasonStart(30)).toBe(27);
    expect(seasonStart(26)).toBe(14);
  });
  it('gives every pair one game at each ground in the league stage', () => {
    expect(new Set(leagueStage.map((g) => g.teams.join('>'))).size).toBe(12);
    for (const code of Object.keys(TEAMS)) {
      expect(leagueStage.filter((g) => g.teams.includes(code))).toHaveLength(6);
      expect(leagueStage.filter((g) => g.venue === team(code).city)).toHaveLength(3);
    }
  });
  it('never plays the same league fixture twice in a row', () => {
    for (let i = 1; i < leagueStage.length; i++) expect([...leagueStage[i]!.teams].sort()).not.toEqual([...leagueStage[i - 1]!.teams].sort());
  });
  it('does not know the sides of a final until it is played', () => {
    expect(fixtureInfo(13)).toMatchObject({ teams: null, venue: null });
    expect(() => newMatch('demo', 13, 20)).toThrow(/final/);
    const final = newMatch('demo', 13, 20, 0, null, ['RAN', 'KOC']);
    expect(fixtureOf(final)).toEqual({ cycle: 13, season: 1, matchNo: 13, of: 12, stage: 'final', teams: ['RAN', 'KOC'], venue: 'Ranchi' });
    expect(fixtureOf(newMatch('demo', 14, 20))).toEqual(fixtureInfo(14));
  });
});

describe('results', () => {
  const { state, last } = playUntil((s) => s.result !== null, 'league');
  const result = resultOf(state, last!.ts);

  it('records both innings and who won', () => {
    expect(result).toMatchObject({ cycle: 1, season: 1, matchNo: 1, stage: 'league', teams: state.teams, quotaBalls: 120, result: state.result, winner: state.winner, endedAt: last!.ts });
    expect(result.innings.map((i) => [i.team, i.runs, i.wickets])).toEqual(state.innings.map((i) => [i.battingTeam, i.runs, i.wickets]));
    expect(result.venue).toBe(team(state.teams[0]).city);
  });
  it('refuses a game that is still going', () => {
    expect(() => resultOf(playUntil((s) => s.seq === 10).state, 0)).toThrow();
  });
  it('names a player of the match who played in it, with figures from the scorecard', () => {
    const star = result.playerOfMatch!;
    expect(state.teams).toContain(star.team);
    expect(team(star.team).players.map((p) => p.name)).toContain(star.name);
    const bat = state.innings.flatMap((i) => i.batters).find((b) => b.name === star.name);
    const bowl = state.innings.flatMap((i) => i.bowlers).find((b) => b.name === star.name);
    const figures = [bat && `${bat.runs}${bat.out ? '' : '*'} (${bat.balls})`, bowl && `${bowl.wickets}/${bowl.runs}`].filter(Boolean) as string[];
    expect(figures.some((f) => star.line.includes(f))).toBe(true);
    expect(playerOfMatch(state)).toEqual(star);
  });
  it('has nobody to name before a ball is bowled', () => {
    expect(playerOfMatch(playUntil(() => true).state)).toBeNull();
  });
});

describe('points table', () => {
  // Game 1 is MON v JAC, game 2 is KOC v RAN, game 3 is JAC v KOC.
  const results = [
    game(1, [180, 5, 120], [150, 10, 100], 'MON'), // JAC bowled out: charged 20 overs
    game(2, [160, 7, 120], [160, 9, 120], null),
    game(3, [140, 8, 120], [141, 3, 90], 'KOC'),
    game(13, [200, 2, 120], [100, 10, 60], 'MON', ['MON', 'KOC']), // the final: not a league game
    game(14, [200, 2, 120], [100, 10, 60], 'MON'), // another season
  ];
  const table = pointsTable(results, 1);

  it('lists every team, also one that has not played', () => {
    expect(table.map((r) => r.code).sort()).toEqual(Object.keys(TEAMS).sort());
  });
  it('gives 2 for a win and 1 for a tie, and counts only the league games of that season', () => {
    const row = (code: string) => table.find((r) => r.code === code)!;
    expect(row('MON')).toMatchObject({ played: 1, won: 1, lost: 0, tied: 0, points: 2 });
    expect(row('KOC')).toMatchObject({ played: 2, won: 1, lost: 0, tied: 1, points: 3 });
    expect(row('RAN')).toMatchObject({ played: 1, tied: 1, points: 1 });
    expect(row('JAC')).toMatchObject({ played: 2, won: 0, lost: 2, points: 0 });
  });
  it('works out net run rate, charging a side that was bowled out its full overs', () => {
    const row = (code: string) => table.find((r) => r.code === code)!;
    expect(row('MON').nrr).toBe(1.5); // 180/20 - 150/20
    expect(row('RAN').nrr).toBe(0);
    expect(row('KOC').nrr).toBe(1.1); // 301 in 35 overs (8.6) - 300 in 40 overs (7.5)
    expect(table.reduce((sum, r) => sum + r.points, 0)).toBe(6);
  });
  it('orders by points, then net run rate', () => {
    expect(table.map((r) => r.code)).toEqual(['KOC', 'MON', 'RAN', 'JAC']);
    const level = pointsTable([game(1, [150, 5, 120], [120, 5, 120], 'MON'), game(2, [150, 5, 120], [140, 5, 120], 'KOC')], 1);
    expect(level.map((r) => r.code).slice(0, 2)).toEqual(['MON', 'KOC']);
  });
});

describe('the final', () => {
  // RAN win all six of theirs, batting first or chasing. In the other games the side batting first wins, KOC by most.
  const league = leagueStage.map((g) => {
    const winner = g.teams.includes('RAN') ? 'RAN' : g.teams[0];
    return winner === g.teams[0]
      ? game(g.cycle, [winner === 'KOC' ? 190 : 150, 5, 120], [140, 6, 120], winner)
      : game(g.cycle, [140, 6, 120], [141, 5, 110], winner);
  });

  it('is between the top two of the table, with the side that finished first at home', () => {
    expect(pointsTable(league, 1).map((r) => [r.code, r.points]).slice(0, 2)).toEqual([['RAN', 12], ['KOC', 4]]);
    expect(finalists(league, 1)).toEqual(['RAN', 'KOC']);
  });
  it('makes its winners the champions, whoever topped the table', () => {
    expect(champion(league, 1)).toBeNull();
    const final = game(13, [150, 8, 120], [151, 4, 112], 'KOC', ['RAN', 'KOC']);
    expect(champion([...league, final], 1)).toBe('KOC');
    expect(champion([...league, final], 2)).toBeNull();
    expect(pointsTable([...league, final], 1)).toEqual(pointsTable(league, 1));
  });
  it('gives a tied final to the side that finished higher in the league', () => {
    const tied = game(13, [150, 8, 120], [150, 9, 120], null, ['RAN', 'KOC']);
    expect(titleWinner(tied)).toBe('RAN');
    expect(champion([...league, tied], 1)).toBe('RAN');
  });

  // One-over games played the way the server plays them, into the season after the final.
  const balls: Ball[] = [];
  const played: GameResult[] = [];
  let state = newMatch('demo', 1, 1);
  while (state.cycle < 15) { const next = bowlNext(state, 'final', balls.length, played); balls.push(next.ball); state = next.state; }
  const final = played.find((r) => r.cycle === 13)!;

  it('follows the league stage in play: game 13 is the top two, then a new season starts', () => {
    expect(final).toMatchObject({ season: 1, matchNo: 13, stage: 'final', teams: finalists(played, 1) });
    expect(final.venue).toBe(team(final.teams[0]).city);
    expect(pointsTable(played, 1).reduce((sum, row) => sum + row.played, 0)).toBe(24);
    expect(played.find((r) => r.cycle === 14)).toMatchObject({ season: 2, matchNo: 1, stage: 'league', teams: fixtureInfo(1).teams });
  });
  it('can be rebuilt from its balls alone, with no table to look at', () => {
    const opening = balls.find((b) => b.cycle === 13)!;
    expect(sidesOf(opening)).toEqual(final.teams);
    expect(sidesOf(balls.find((b) => b.cycle === 13 && b.innings === 2)!)).toEqual(final.teams);
    const rebuilt = balls.reduce(applyBall, newMatch('demo', 1, 1));
    expect(rebuilt).toEqual(state);
    // A fan who joins during the final holds only an older game.
    const joined = balls.filter((b) => b.cycle >= 13).reduce(applyBall, newMatch('demo', 9, 1));
    expect(joined.teams).toEqual(state.teams);
    expect(createBall(rebuilt, 'final', 0).ball).toEqual(createBall(state, 'final', 0).ball);
  });
  it('keeps its scorecard on the server like any other game', () => {
    const runtime = new MatchRuntime(null as never, 'demo', 'Demo', 1, 6, silentLog);
    for (const ball of balls) runtime.ingest(ball);
    const card = runtime.gameState(13)!;
    expect(card.teams).toEqual(final.teams);
    expect(resultOf(card, final.endedAt)).toEqual(final);
    expect(runtime.finishedGames().map((g) => g.state.cycle)).toEqual([9, 10, 11, 12, 13, 14]); // six kept; game 15 is still going
  });
});
