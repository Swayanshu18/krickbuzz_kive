import type { Player, Team } from './types.ts';

const p = (name: string, bat: number, bowl = 0, style?: 'pace' | 'spin', keeper = false): Player => ({
  name, bat, bowl, ...(style ? { style } : {}), ...(keeper ? { keeper } : {}),
});

/** Fictional sides. First names and surnames are unique, so "Ask" can match a player by either. */
export const TEAMS: Record<string, Team> = {
  MON: {
    code: 'MON', name: 'Mumbai Monsoons', city: 'Mumbai', nickname: 'Monsoons',
    players: [
      p('Aarav Kulkarni', 84), p('Dev Mistry', 78), p('Ishaan Bhosale', 86), p('Neel Wagle', 74, 0, undefined, true),
      p('Zubin Daruwala', 72, 55, 'pace'), p('Omkar Shinde', 66, 62, 'spin'), p('Tejas Gawde', 55, 66, 'pace'),
      p('Farhan Qazi', 40, 76, 'spin'), p('Yash Pednekar', 26, 80, 'pace'), p('Sahil Tamhane', 18, 78, 'pace'), p('Bhavesh Lad', 10, 74, 'spin'),
    ],
  },
  JAC: {
    code: 'JAC', name: 'Jaipur Jackals', city: 'Jaipur', nickname: 'Jackals',
    players: [
      p('Kunwar Rathore', 82), p('Lakshya Meena', 76), p('Vihaan Shekhawat', 88), p('Pranav Bissa', 73, 0, undefined, true),
      p('Gautam Solanki', 70, 58, 'spin'), p('Hemant Choudhary', 68, 60, 'pace'), p('Aftab Naqvi', 54, 68, 'spin'),
      p('Rudra Panwar', 38, 75, 'pace'), p('Mohit Saini', 24, 82, 'pace'), p('Chirag Kothari', 16, 77, 'spin'), p('Umesh Gurjar', 9, 73, 'pace'),
    ],
  },
  KOC: {
    code: 'KOC', name: 'Kochi Kraits', city: 'Kochi', nickname: 'Kraits',
    players: [
      p('Adithya Menon', 85), p('Basil Kurian', 77), p('Nandan Pillai', 83), p('Jerin Thomas', 75, 0, undefined, true),
      p('Sreehari Warrier', 71, 57, 'spin'), p('Eldho Varghese', 67, 61, 'pace'), p('Midhun Nair', 53, 67, 'pace'),
      p('Riyas Koya', 39, 77, 'spin'), p('Anoop Kartha', 25, 79, 'pace'), p('Vishnu Marar', 17, 78, 'spin'), p('Shyam Chacko', 11, 75, 'pace'),
    ],
  },
  RAN: {
    code: 'RAN', name: 'Ranchi Rhinos', city: 'Ranchi', nickname: 'Rhinos',
    players: [
      p('Ayush Mahto', 83), p('Birsa Tirkey', 79), p('Kartik Oraon', 85), p('Samar Lakra', 74, 0, undefined, true),
      p('Danish Ansari', 73, 56, 'pace'), p('Manish Soren', 65, 63, 'spin'), p('Harsh Munda', 56, 65, 'pace'),
      p('Imran Alam', 37, 76, 'pace'), p('Prakash Hembrom', 27, 81, 'spin'), p('Suraj Toppo', 15, 78, 'pace'), p('Lalit Besra', 8, 74, 'spin'),
    ],
  },
};

const FIXTURES: [string, string][] = [
  ['MON', 'JAC'], ['KOC', 'RAN'], ['JAC', 'KOC'], ['RAN', 'MON'], ['KOC', 'MON'], ['JAC', 'RAN'],
];

/** In the league stage every pair of teams meets twice, once at each ground. */
export const LEAGUE_GAMES = FIXTURES.length * 2;
/** A season is the league stage and then a final between the top two of the table. */
export const SEASON_GAMES = LEAGUE_GAMES + 1;

/** Where a game sits in its season. `matchNo` runs from 1; the game after the league stage is the final. */
export function placeOf(cycle: number): { season: number; matchNo: number; stage: 'league' | 'final' } {
  const matchNo = ((cycle - 1) % SEASON_GAMES) + 1;
  return { season: Math.floor((cycle - 1) / SEASON_GAMES) + 1, matchNo, stage: matchNo > LEAGUE_GAMES ? 'final' : 'league' };
}

/**
 * The sides of a league game. The first side listed bats first; the two swap in the second half of the league.
 * A final has no fixed sides, so it gives null: they are the top two of the table when the league stage ends.
 */
export function fixtureFor(cycle: number): [string, string] | null {
  const { matchNo, stage } = placeOf(cycle);
  if (stage === 'final') return null;
  const f = FIXTURES[(matchNo - 1) % FIXTURES.length]!;
  return matchNo <= FIXTURES.length ? [f[0], f[1]] : [f[1], f[0]];
}

const SIDE_OF = new Map(Object.values(TEAMS).flatMap((t) => t.players.map((player) => [player.name, t.code] as const)));
/** The side a player belongs to. Names are unique across the sides. */
export const teamOfPlayer = (name: string): string | null => SIDE_OF.get(name) ?? null;

export function team(code: string): Team {
  const t = TEAMS[code];
  if (!t) throw new Error(`Unknown team ${code}`);
  return t;
}
