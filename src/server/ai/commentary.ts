/**
 * One line of commentary per ball, written after the ball has already gone out.
 *
 * In order of preference:
 *   ai     a model writes a line for this exact ball, if someone is watching and quota allows
 *   bank   a line a model wrote earlier with placeholders, filled in from this ball's data
 *   rules  a built-in line, filled in the same way
 * A game has about 24 balls a minute and a free plan may allow 100 requests a day, so the bank gives
 * every ball an AI-written line for about 13 calls in total. It is kept in the database.
 */
import type { Ball, CommentarySource } from '../../shared/types.ts';
import type { Db } from '../db.ts';
import type { Log } from '../log.ts';
import { ballFacts, commentaryIsSafe, numbersIn, oneLine, withoutZones } from './guard.ts';
import type { Llm } from './llm.ts';

const RULES = {
  dot: ['{bowler} with {delivery}, {batter} {shot}. No run.', '{batter} {shot}. {bowler} gives nothing away.', 'No run. {bowler} keeps it tight to {batter}.', '{delivery} from {bowler} and {batter} {shot}. Dot ball.'],
  run: ['{batter} {shot} towards {zone} for {runs}.', '{delivery} from {bowler}, and {batter} picks up {runs} through {zone}.', '{runs} to {batter}, worked into the gap at {zone}.'],
  four: ['Four! {batter} {shot} {bowler} through {zone}.', '{batter} {shot} it past {zone} and it races away for four.', 'Too much width from {bowler}, and {batter} finds the rope at {zone}. Four.'],
  six: ['Six! {batter} {shot} {bowler} over {zone}.', '{batter} {shot} it high and long over {zone}. Six runs.', 'All the way! {batter} clears {zone} off {bowler} for six.'],
  bowled: ['Bowled! {delivery} from {bowler} beats {batter} and hits the stumps.', '{bowler} knocks over {batter}. Bowled, and the stumps are a mess.'],
  caught: ['Out! {batter} goes for the big shot and picks out {fielder} at {zone}.', 'Caught! {fielder} holds on, and {bowler} has {batter}.'],
  caughtbowled: ['Caught and bowled! {bowler} takes it off his own bowling to remove {batter}.'],
  lbw: ['Lbw! {batter} misses {delivery} and {bowler} gets the decision.', 'Trapped in front! {bowler} has {batter} lbw.'],
  stumped: ['Stumped! {batter} is beaten by {bowler}, and {fielder} does the rest.'],
  runout: ['Run out! {batter} is short of the crease after quick work from {fielder}.'],
  wide: ['Wide from {bowler}. {batter} lets it go.', '{bowler} strays too far from {batter}. Wide called.'],
  noball: ['No-ball from {bowler}. The next one is a free hit.', '{bowler} oversteps. No-ball, and a free hit to come.'],
  bye: ['Past everyone! They steal byes as {batter} misses {delivery}.'],
  legbye: ['Off the pads, and they take leg byes. {batter} missed {delivery}.'],
} as const;
export type LineKind = keyof typeof RULES;
export const LINE_KINDS = Object.keys(RULES) as LineKind[];

export function kindOf(b: Ball): LineKind {
  if (b.wicket) {
    if (b.wicket.kind === 'run out') return 'runout';
    if (b.wicket.kind === 'caught' && b.wicket.fielder === b.bowler) return 'caughtbowled';
    return b.wicket.kind;
  }
  if (b.extra) return b.extra.kind;
  if (b.runsBat === 6) return 'six';
  if (b.runsBat === 4) return 'four';
  return b.runsBat ? 'run' : 'dot';
}

const surname = (name: string) => name.split(' ').at(-1)!;

/** Fill a line from the ball, or return null if it needs something this ball does not have. */
export function fillLine(line: string, b: Ball): string | null {
  const values: Record<string, string | null | undefined> = {
    batter: surname(b.batter), bowler: surname(b.bowler), zone: b.detail.zone,
    fielder: b.wicket?.fielder ? surname(b.wicket.fielder) : null,
    delivery: b.detail.delivery, shot: b.detail.shot,
    runs: ({ 1: 'a single', 2: 'two runs', 3: 'three runs' } as Record<number, string>)[b.runsBat],
  };
  let missing = false;
  const text = line.replace(/\{(\w+)\}/g, (_m, key: string) => values[key] ?? ((missing = true), ''));
  return missing ? null : text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Placeholders a bank line may use. {delivery} and {shot} are left out: models bend the grammar
 * around them ("a crisp a slower ball"), and names and places always fit.
 */
const ALLOWED = (kind: LineKind) => {
  const used = RULES[kind].flatMap((l) => [...l.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
  return new Set(['batter', 'bowler', ...used.filter((p) => p !== 'delivery' && p !== 'shot')]);
};
/** A bank line is used for many balls, so it must not say how this one was bowled or played. */
const SPECIFICS = /\b(yorkers?|bouncers?|short|full|good length|slower|quicker|googly|spin\w*|flight\w*|drift\w*|swing\w*|swung|driv\w*|drove|cuts?|pull\w*|sweep\w*|swept|flick\w*|loft\w*|hook\w*|glanc\w*|edg\w*|defen\w*|block\w*|leaves|left alone|slic\w*|punch\w*|push\w*|pads?|padded|nudg\w*|tuck\w*|chip\w*|scoop\w*|elegan\w*|graceful\w*|showcas\w*|stands? still|stays? still)\b/i;

/** Only a six clears the rope, so these words are wrong for any other ball. */
const OVER_THE_ROPE = /\b(clears?|cleared|sail\w*|maximum|(over|beyond) the (rope|ropes|fence|boundary)|into the stands|big one)\b/i;
/** "Dead ball" is a different event in the laws, and we do not know a player's pronouns. */
const NEVER = /\b(dead ball|his|her|he|she|him)\b/i;

export function bankLineIsSafe(kind: LineKind, line: string): boolean {
  if (line.length > 160 || /[\r\n<>]/.test(line)) return false;
  const placeholders = [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  if (!placeholders.includes('batter') && !placeholders.includes('bowler')) return false;
  if (placeholders.some((p) => !ALLOWED(kind).has(p))) return false;
  const rest = withoutZones(line.replace(/\{\w+\}/g, ''));
  if (/[{}]/.test(rest)) return false;
  const expected = kind === 'four' ? [4] : kind === 'six' ? [6] : [];
  if (numbersIn(rest).some((n) => !expected.includes(n))) return false;
  if (/\b(crowd|record|milestone|debut|hat[- ]trick|season|captain|century)\b/i.test(rest)) return false;
  if (SPECIFICS.test(rest) || NEVER.test(rest) || (kind !== 'six' && OVER_THE_ROPE.test(rest))) return false;
  const isWicket = ['bowled', 'caught', 'caughtbowled', 'lbw', 'stumped', 'runout'].includes(kind);
  return isWicket || !/\b(wicket|dismissed|caught|gone|lbw|stumped|departs)\b/i.test(rest);
}

const EVENTS: Record<LineKind, string> = {
  dot: 'a dot ball: no run scored', run: 'one, two or three runs taken off the bat', four: 'a four', six: 'a six',
  bowled: 'the batter is bowled', caught: 'the batter is caught by a fielder', caughtbowled: 'the bowler catches the batter off their own bowling',
  lbw: 'the batter is out lbw', stumped: 'the wicketkeeper stumps the batter', runout: 'the batter is run out by a fielder',
  wide: 'a wide', noball: 'a no-ball, so the next ball is a free hit', bye: 'byes: the batter missed it, and so did the keeper', legbye: 'leg byes off the pads',
};

const LIVE_PROMPT = `You are a cricket commentator. The user message is JSON describing one delivery.
Write one lively line of commentary, 8 to 25 words, in English.
Use surnames. Say what happened, not the score.
Use only facts in the JSON. Do not add numbers, milestones, records, crowd reactions, weather, or anyone not named in it.
Reply as JSON: {"line": "..."}`;

const BANK_PROMPT = `You write reusable lines for a live cricket feed. The user message is JSON with an event and the placeholders you may use.
Write 14 different lines for that event. Sound like a sharp TV commentator: short, plain, spoken English, 6 to 16 words. Vary the openings.
{batter} and {bowler} are surnames, {fielder} is a surname, {zone} is a field position such as "mid-wicket", {runs} is "a single", "two runs" or "three runs". Copy them exactly, in single braces, and use {batter} or {bowler} in every line.
Each line is used for many different balls, so never say what kind of delivery or shot it was. No other names, no numbers, no records, milestones or crowd. No flowery words, no "he" or "she". Only a six clears the rope.
Good, for a dot ball: "Nothing doing for {batter} there. {bowler} wins that one."
Bad: "{bowler} crafts a graceful ball that kisses the pitch, dot assured."
Reply as JSON: {"lines": ["..."]}`;

const BANK_TARGET = 8;
/** With fewer lines than this, fans would notice the same one coming back. */
const BANK_MIN = 4;
/** Stop asking for a kind of line whose replies keep failing the checks, or it would use up the quota. */
const MAX_REFILLS = 3;
const MAX_IN_FLIGHT = 2;

export class Commentator {
  private bank = new Map<LineKind, string[]>();
  private inFlight = 0;
  private refills = new Map<LineKind, number>();
  private turn = new Map<LineKind, number>();

  constructor(private deps: {
    db: Db; llm: Llm; log: Log;
    viewers: (matchId: string) => number;
    publish: (matchId: string, seq: number, text: string, source: CommentarySource) => void;
  }) {}

  async loadBank(): Promise<void> {
    for (const { kind, line } of await this.deps.db.query('SELECT kind, line FROM commentary_bank ORDER BY kind, line')) {
      if (LINE_KINDS.includes(kind) && bankLineIsSafe(kind, line)) this.bank.set(kind, [...(this.bank.get(kind) ?? []), line]);
      // Lines saved under older, looser rules are removed.
      else await this.deps.db.query('DELETE FROM commentary_bank WHERE kind = $1 AND line = $2', [kind, line]);
    }
  }

  /** Top up one kind of line. Called now and then by the leader. */
  async refillBank(): Promise<void> {
    if (!this.deps.llm.enabled) return;
    const size = (k: LineKind) => this.bank.get(k)?.length ?? 0;
    const kind = LINE_KINDS.filter((k) => size(k) < BANK_TARGET && (this.refills.get(k) ?? 0) < MAX_REFILLS).sort((a, b) => size(a) - size(b))[0];
    if (!kind) return;
    const reply = await this.deps.llm.json({
      tier: 'smart', purpose: 'background', system: BANK_PROMPT, maxTokens: 1500, timeoutMs: 20_000,
      input: { event: kind, placeholders: [...ALLOWED(kind)].map((p) => `{${p}}`), description: EVENTS[kind] },
    });
    if (!reply) return; // No quota or no answer: try again later.
    this.refills.set(kind, (this.refills.get(kind) ?? 0) + 1);
    const lines = (Array.isArray(reply.lines) ? reply.lines : []).filter((l): l is string => typeof l === 'string' && bankLineIsSafe(kind, l));
    for (const line of lines) {
      await this.deps.db.query('INSERT INTO commentary_bank (kind, line) VALUES ($1, $2) ON CONFLICT DO NOTHING', [kind, line]);
    }
    this.bank.set(kind, [...new Set([...(this.bank.get(kind) ?? []), ...lines])]);
    if (lines.length) this.deps.log.info({ kind, added: lines.length }, 'commentary bank topped up');
  }

  /** Fire and forget: the live feed never waits for this. */
  enqueue(ball: Ball): void {
    void this.write(ball).catch((err) => this.deps.log.error({ err, seq: ball.seq }, 'commentary failed'));
  }

  private async write(ball: Ball): Promise<void> {
    const { text, source } = (await this.fromModel(ball)) ?? this.fromLines(ball);
    await this.deps.db.query('UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2', [ball.matchId, ball.seq, text, source]);
    this.deps.publish(ball.matchId, ball.seq, text, source);
  }

  private async fromModel(ball: Ball): Promise<{ text: string; source: CommentarySource } | null> {
    const { llm, viewers } = this.deps;
    // On a small plan, spend live calls on the balls fans will talk about. The bank covers the rest.
    if (llm.scarce && !ball.wicket && ball.runsBat < 4) return null;
    if (!llm.enabled || this.inFlight >= MAX_IN_FLIGHT || viewers(ball.matchId) === 0) return null;
    this.inFlight++;
    try {
      const reply = await llm.json({
        tier: 'fast', purpose: 'background', system: LIVE_PROMPT, input: ballFacts(ball), maxTokens: 300, timeoutMs: 5000,
      });
      const text = oneLine(reply?.line, 200);
      return text && commentaryIsSafe(text, ball) ? { text, source: 'ai' } : null;
    } finally {
      this.inFlight--;
    }
  }

  fromLines(ball: Ball): { text: string; source: CommentarySource } {
    const kind = kindOf(ball);
    const fill = (lines: readonly string[]) => lines.map((l) => fillLine(l, ball)).filter((l) => l !== null);
    const banked = fill(this.bank.get(kind) ?? []);
    // Take turns, so a line comes back only after all the others.
    const turn = this.turn.get(kind) ?? ball.seq;
    this.turn.set(kind, turn + 1);
    if (banked.length >= BANK_MIN) return { text: banked[turn % banked.length]!, source: 'bank' };
    const rules = fill(RULES[kind]);
    return { text: rules[turn % rules.length] ?? `${surname(ball.bowler)} to ${surname(ball.batter)}.`, source: 'rules' };
  }
}
