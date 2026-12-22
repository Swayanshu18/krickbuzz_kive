export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export type ExtraKind = 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'stumped' | 'run out';

export interface Player {
  name: string;
  /** 0-100 skill, used only by the simulator. */
  bat: number;
  bowl: number;
  style?: 'pace' | 'spin';
  keeper?: boolean;
}
export interface Team {
  code: string;
  name: string;
  city: string;
  nickname: string;
  players: Player[];
}

export interface Score {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  /** Overs as shown on a scoreboard: "4.3" is 4 overs and 3 legal balls. */
  overs: string;
  runRate: number;
  target: number | null;
  runsNeeded: number | null;
  ballsLeft: number;
  requiredRate: number | null;
}

/** One delivery. `over` starts at 1, matching the `over` that predictions use. */
export interface Ball {
  type: 'ball';
  matchId: string;
  seq: number;
  /** The demo match loops forever; each replayed game is a new cycle. */
  cycle: number;
  innings: number;
  over: number;
  /** 1-6. A wide or no-ball repeats the number of the ball to be re-bowled. */
  ball: number;
  legal: boolean;
  batter: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extra: { kind: ExtraKind; runs: number } | null;
  /** Total runs added by this delivery. */
  runs: number;
  wicket: { kind: WicketKind; out: string; fielder: string | null } | null;
  freeHit: boolean;
  detail: { delivery: string; shot: string; zone: string | null };
  score: Score;
  commentary: string | null;
  commentarySource: CommentarySource | null;
  /** Epoch milliseconds at which the ball was created. */
  ts: number;
}
/** ai: written for this ball. bank: AI-written line filled with ball data. rules: built-in line. */
export type CommentarySource = 'ai' | 'bank' | 'rules';

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
}
export interface BowlerLine {
  name: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  maidens: number;
  wides: number;
  noBalls: number;
  dots: number;
}
export interface OverLine {
  over: number;
  bowler: string;
  runs: number;
  /** Runs charged to the bowler; a completed over with 0 is a maiden. */
  conceded: number;
  wickets: number;
  marks: string[];
  complete: boolean;
}
export interface Partnership {
  wicket: number;
  runs: number;
  balls: number;
  batters: [string, string];
}
export interface InningsState {
  number: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: { wides: number; noBalls: number; byes: number; legByes: number };
  batters: BatterLine[];
  bowlers: BowlerLine[];
  striker: string | null;
  nonStriker: string | null;
  freeHit: boolean;
  partnerships: Partnership[];
  fallOfWickets: { wicket: number; runs: number; overs: string; player: string }[];
  overs: OverLine[];
  target: number | null;
  closed: boolean;
}
export interface MatchState {
  matchId: string;
  cycle: number;
  oversPerInnings: number;
  teams: [string, string];
  innings: InningsState[];
  seq: number;
  result: string | null;
  winner: string | null;
  previousResult: string | null;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exact: number;
  near: number;
  predictions: number;
}
export interface Prediction {
  id: string;
  cycle: number;
  innings: number;
  over: number;
  bucket: Bucket;
  points: number | null;
  actualRuns: number | null;
  createdAt: number;
}
export interface ChatMessage {
  id: string;
  userId: string;
  name: string;
  text: string;
  ts: number;
}
export interface InningsSummary {
  cycle: number;
  innings: number;
  seq: number;
  headline: string;
  summary: string;
  highlights: string[];
  source: 'ai' | 'rules';
}
/** Where a game sits in the league. */
export interface FixtureInfo {
  cycle: number;
  season: number;
  /** 1 to `of` within the season. */
  matchNo: number;
  of: number;
  /** The side batting first, then the side chasing. */
  teams: [string, string];
  venue: string;
}
/** A finished game, kept after its balls are dropped. */
export interface GameResult {
  cycle: number;
  season: number;
  matchNo: number;
  venue: string;
  teams: [string, string];
  /** Legal balls each side could face; a side bowled out is charged all of them for net run rate. */
  quotaBalls: number;
  innings: { team: string; runs: number; wickets: number; legalBalls: number }[];
  result: string;
  /** null when the match was tied. */
  winner: string | null;
  playerOfMatch: { name: string; team: string; line: string } | null;
  endedAt: number;
}
export interface TableRow {
  code: string;
  played: number;
  won: number;
  lost: number;
  tied: number;
  points: number;
  nrr: number;
}
/** GET /api/matches/:id/games */
export interface League {
  current: FixtureInfo;
  next: FixtureInfo;
  /** Newest first. `scorecard` says whether the full scorecard can still be opened. */
  results: (GameResult & { scorecard: boolean })[];
  table: TableRow[];
  lastSeason: { season: number; winner: string } | null;
}
export type Role = 'fan' | 'admin';
export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
}

/** Everything the server pushes over the WebSocket. */
export type ServerEvent =
  | Ball
  | { type: 'hello'; matchId: string; latestSeq: number; oldestSeq: number; viewers: number }
  | { type: 'caught_up'; seq: number }
  | { type: 'commentary'; seq: number; text: string; source: CommentarySource }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'over_result'; cycle: number; innings: number; over: number; runs: number; bucket: Bucket }
  | { type: 'leaderboard'; leaderboard: LeaderboardRow[] }
  | { type: 'innings_summary'; summary: InningsSummary }
  | { type: 'presence'; viewers: number };
