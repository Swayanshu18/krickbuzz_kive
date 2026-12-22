/** Results, the points table and old scorecards. They change only when a game ends, so they are fetched then. */
import { useEffect, useState } from 'react';
import type { GameResult, League, MatchState } from '../../src/shared/types.ts';
import { api } from './api.ts';

const MATCH = 'demo';
const SAVED = 'krikbuzz.league';

function saved(): League | null {
  try { const l = JSON.parse(localStorage.getItem(SAVED) ?? 'null'); return l?.table && l?.results ? l : null; } catch { return null; }
}

/**
 * The league as of the game on screen. `cycle` and `finished` come from the live match:
 * when either changes, a game has just ended or begun and there is a new result to show.
 */
export function useLeague(cycle: number | undefined, finished: boolean): League | null {
  const [league, setLeague] = useState<League | null>(saved);
  useEffect(() => {
    if (cycle === undefined) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const newest = finished ? cycle : cycle - 1;
    const load = (triesLeft: number) => {
      api<League>(`/matches/${MATCH}/games`).then((l) => {
        if (stopped) return;
        setLeague(l);
        try { localStorage.setItem(SAVED, JSON.stringify(l)); } catch { /* full or blocked */ }
        // The result is stored a moment after the last ball. If it is not there yet, look once more.
        if (newest >= 1 && (l.results[0]?.cycle ?? 0) < newest && triesLeft > 0) timer = setTimeout(() => load(triesLeft - 1), 3000);
      }, () => { if (!stopped && triesLeft > 0) timer = setTimeout(() => load(triesLeft - 1), 5000); });
    };
    load(2);
    return () => { stopped = true; clearTimeout(timer); };
  }, [cycle, finished]);
  return league;
}

export interface PastGame { game: GameResult | null; state: MatchState }
/** A finished game never changes, so each one is fetched once. */
const games = new Map<number, PastGame>();

export function usePastGame(cycle: number): { status: 'loading' | 'ready' | 'gone' | 'error'; data: PastGame | null; retry: () => void } {
  const [, redraw] = useState(0);
  const [status, setStatus] = useState<'loading' | 'gone' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const data = games.get(cycle) ?? null;
  useEffect(() => {
    if (games.has(cycle)) return;
    let stopped = false;
    setStatus('loading');
    api<PastGame>(`/matches/${MATCH}/games/${cycle}`).then(
      (g) => { if (g.state.result) games.set(cycle, g); if (!stopped) { if (!g.state.result) setStatus('gone'); redraw((n) => n + 1); } },
      (err) => { if (!stopped) setStatus(err?.status === 404 ? 'gone' : 'error'); },
    );
    return () => { stopped = true; };
  }, [cycle, attempt]);
  return { status: data ? 'ready' : status, data, retry: () => setAttempt((n) => n + 1) };
}
