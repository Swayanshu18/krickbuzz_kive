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

/** The fixture for a game. The first side listed bats first; it alternates between rounds. */
export function fixtureFor(cycle: number): [string, string] {
  const f = FIXTURES[(cycle - 1) % FIXTURES.length]!;
  const round = Math.floor((cycle - 1) / FIXTURES.length);
  return round % 2 === 0 ? [f[0], f[1]] : [f[1], f[0]];
}

export function team(code: string): Team {
  const t = TEAMS[code];
  if (!t) throw new Error(`Unknown team ${code}`);
  return t;
}
