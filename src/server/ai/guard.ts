/** Checks on text a model wrote, before any fan sees it. Every number and player must come from the facts. */
import { TEAMS } from '../../shared/teams.ts';
import type { Ball } from '../../shared/types.ts';

const WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, century: 100, duck: 0,
  twice: 2, thrice: 3, double: 2, triple: 3, pair: 2, dozen: 12,
};

export function numbersIn(text: string): number[] {
  const found = (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const lower = text.toLowerCase().replace(/half[- ]century/g, 'fifty');
  for (const word of lower.match(/[a-z]+/g) ?? []) {
    const n = WORDS[word] ?? WORDS[word.replace(/(e?s)$/, '')];
    if (n !== undefined) found.push(n);
  }
  return found;
}

const ALL_PLAYERS = Object.values(TEAMS).flatMap((t) => t.players.map((p) => p.name));
const mentions = (text: string, name: string) => name.split(' ').some((part) => new RegExp(`\\b${part}\\b`).test(text));

/** Numbers or players in `text` that are not in `facts`. Empty means the text is grounded. */
export function ungrounded(text: string, facts: unknown): string[] {
  const source = JSON.stringify(facts);
  const allowed = new Set(numbersIn(source));
  return [
    ...numbersIn(text).filter((n) => !allowed.has(n)).map(String),
    ...ALL_PLAYERS.filter((name) => mentions(text, name) && !mentions(source, name)),
  ];
}

export const oneLine = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= max && !/[\r\n<>{}]/.test(text) ? text : null;
};

/** What the commentator is told about a ball: the stored delivery and nothing else. */
export const ballFacts = (b: Ball) => ({
  over: `${b.over - 1}.${b.ball}`, bowler: b.bowler, batter: b.batter,
  delivery: b.detail.delivery, shot: b.detail.shot, zone: b.detail.zone,
  runsOffBat: b.runsBat, extra: b.extra, totalRuns: b.runs, wicket: b.wicket, freeHit: b.freeHit,
  scoreAfter: `${b.score.runs}/${b.score.wickets}`,
});

/** "mid-wicket" is a place on the field, not a wicket. */
export const withoutZones = (text: string) => text.replace(/\bmid[- ]?wicket\b/gi, 'midfield');

/** Commentary must also describe the right event: no "six" for a four, no "gone!" without a wicket. */
export function commentaryIsSafe(text: string, b: Ball): boolean {
  const line = withoutZones(text);
  if (ungrounded(line, ballFacts(b)).length) return false;
  if (/\b(six|sixer|maximum)\b/i.test(line) && b.runsBat !== 6) return false;
  if (/\b(four|boundary)\b/i.test(line) && b.runs !== 4 && b.runsBat !== 4) return false;
  if (/\b(wicket|dismissed|caught|gone|lbw|stumped|run out|departs)\b/i.test(line) && !b.wicket) return false;
  if (/\b(milestone|record|debut|career|hat[- ]trick)\b/i.test(line)) return false;
  return true;
}
