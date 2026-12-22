import { describe, expect, it } from 'vitest';
import { fixtureInfo, playerOfMatch, pointsTable, resultOf, seasonStart, seasonWinner, SEASON_GAMES } from '../../src/shared/league.ts';
import { TEAMS, team } from '../../src/shared/teams.ts';
import type { GameResult } from '../../src/shared/types.ts';
import { playUntil } from '../helpers.ts';

const game = (cycle: number, first: [number, number, number], second: [number, number, number], winner: string | null): GameResult => {
  const info = fixtureInfo(cycle);
  return {
    cycle, season: info.season, matchNo: info.matchNo, venue: info.venue, teams: info.teams, quotaBalls: 120,
    innings: [first, second].map(([runs, wickets, legalBalls], i) => ({ team: info.teams[i]!, runs, wickets, legalBalls })),
    result: winner ? `${team(winner).name} won` : 'Match tied', winner, playerOfMatch: null, endedAt: cycle,
  };
};

describe('fixtures', () => {
  it('numbers games within a season of twelve', () => {
    expect(fixtureInfo(1)).toMatchObject({ season: 1, matchNo: 1, of: 12 });
    expect(fixtureInfo(12)).toMatchObject({ season: 1, matchNo: 12 });
    expect(fixtureInfo(13)).toMatchObject({ season: 2, matchNo: 1 });
    expect(fixtureInfo(30)).toMatchObject({ season: 3, matchNo: 6 });
    expect(seasonStart(30)).toBe(25);
  });
  it('gives every pair one game at each ground in a season', () => {
    const games = Array.from({ length: SEASON_GAMES }, (_, i) => fixtureInfo(i + 1));
    expect(new Set(games.map((g) => g.teams.join('>'))).size).toBe(12);
    for (const code of Object.keys(TEAMS)) {
      expect(games.filter((g) => g.teams.includes(code))).toHaveLength(6);
      expect(games.filter((g) => g.venue === team(code).city)).toHaveLength(3);
    }
  });
  it('never plays the same fixture twice in a row', () => {
    for (let c = 1; c < 40; c++) expect([...fixtureInfo(c).teams].sort()).not.toEqual([...fixtureInfo(c + 1).teams].sort());
  });
});

describe('results', () => {
  const { state, last } = playUntil((s) => s.result !== null, 'league');
  const result = resultOf(state, last!.ts);

  it('records both innings and who won', () => {
    expect(result).toMatchObject({ cycle: 1, season: 1, matchNo: 1, teams: state.teams, quotaBalls: 120, result: state.result, winner: state.winner, endedAt: last!.ts });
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
    game(13, [200, 2, 120], [100, 10, 60], 'MON'), // another season
  ];
  const table = pointsTable(results, 1);

  it('lists every team, also one that has not played', () => {
    expect(table.map((r) => r.code).sort()).toEqual(Object.keys(TEAMS).sort());
  });
  it('gives 2 for a win and 1 for a tie, and counts only that season', () => {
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
  it('names a season winner only when the season is complete', () => {
    expect(seasonWinner(results, 1)).toBeNull();
    const full = Array.from({ length: 12 }, (_, i) => { const t = fixtureInfo(i + 1).teams; return game(i + 1, [150, 5, 120], [140, 6, 120], t.includes('RAN') ? 'RAN' : t[0]); });
    expect(seasonWinner(full, 1)).toBe('RAN');
  });
});
