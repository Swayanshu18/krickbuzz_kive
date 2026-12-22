/** The end-of-innings summary. The server picks the three moments; the model only words them. */
import { formatOvers, rate } from '../../shared/scoring.ts';
import { team } from '../../shared/teams.ts';
import type { InningsState, InningsSummary, MatchState } from '../../shared/types.ts';
import { oneLine, ungrounded } from './guard.ts';
import type { Llm } from './llm.ts';

const s = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function summaryFacts(state: MatchState, inn: InningsState) {
  const bat = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]!;
  const bowl = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0]!;
  const stand = [...inn.partnerships].sort((a, b) => b.runs - a.runs)[0]!;
  const over = [...inn.overs].sort((a, b) => b.runs - a.runs)[0]!;
  const total = {
    battingTeam: team(inn.battingTeam).name, bowlingTeam: team(inn.bowlingTeam).name, runs: inn.runs, wickets: inn.wickets,
    overs: formatOvers(inn.legalBalls), runRate: rate(inn.runs, inn.legalBalls),
    ...(inn.number === 1 ? { targetForOpponents: inn.runs + 1 } : { target: inn.target, result: state.result }),
  };
  const highlights = [
    { facts: { topScorer: bat.name, runs: bat.runs, balls: bat.balls, fours: bat.fours, sixes: bat.sixes },
      text: `${bat.name} top-scored with ${bat.runs} off ${s(bat.balls, 'ball')}.` },
    { facts: { bestBowler: bowl.name, wickets: bowl.wickets, runsConceded: bowl.runs, overs: formatOvers(bowl.legalBalls) },
      text: `${bowl.name} had the best figures: ${bowl.wickets}/${bowl.runs} in ${formatOvers(bowl.legalBalls)} overs.` },
    over.runs >= 16
      ? { facts: { biggestOver: over.over, bowler: over.bowler, runs: over.runs }, text: `Over ${over.over}, bowled by ${over.bowler}, went for ${over.runs}.` }
      : { facts: { biggestPartnership: stand.batters, runs: stand.runs, balls: stand.balls }, text: `${stand.batters.join(' and ')} added ${stand.runs} off ${s(stand.balls, 'ball')}, the biggest partnership.` },
  ];
  const summary = `${total.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${total.overs} overs, scoring at ${total.runRate.toFixed(2)} an over. `
    + (inn.number === 1 ? `${total.bowlingTeam} need ${inn.runs + 1} to win.` : `${state.result}.`);
  return { total, highlights, summary };
}

const PROMPT = `You write a short cricket innings summary. The user message is JSON with the innings total and exactly 3 highlights, each with its own facts.
Write a summary of 1 or 2 sentences from "total", then one lively sentence for each highlight, in the same order, using only that highlight's facts.
Do not add or calculate any number, and do not name anyone who is not in the facts.
Reply as JSON: {"summary": "...", "highlights": ["...", "...", "..."]}`;

export async function writeSummary(llm: Llm, state: MatchState, inn: InningsState): Promise<InningsSummary> {
  const facts = summaryFacts(state, inn);
  const base = { cycle: state.cycle, innings: inn.number, seq: state.seq, headline: `${facts.total.battingTeam} ${inn.runs}/${inn.wickets} (${facts.total.overs})` };
  const plain: InningsSummary = { ...base, summary: facts.summary, highlights: facts.highlights.map((h) => h.text), source: 'rules' };
  if (!llm.enabled) return plain;
  const reply = await llm.json({
    tier: 'smart', purpose: 'interactive', system: PROMPT, maxTokens: 900, timeoutMs: 8000,
    input: { total: facts.total, highlights: facts.highlights.map((h) => h.facts) },
  });
  const summary = oneLine(reply?.summary, 400);
  const lines = Array.isArray(reply?.highlights) ? reply.highlights : [];
  // Each sentence is checked against its own facts, so figures cannot move from one player to another.
  const highlights = facts.highlights.map((h, i) => {
    const text = oneLine(lines[i], 200);
    return text && !ungrounded(text, h.facts).length ? text : h.text;
  });
  if (!summary || ungrounded(summary, facts.total).length) return { ...plain, highlights };
  return { ...base, summary, highlights, source: 'ai' };
}
