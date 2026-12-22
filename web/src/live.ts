/**
 * The live match in the browser. State is rebuilt from balls with the same scoring code as the server.
 * On every reconnect the last seq is sent, so the server replays exactly what was missed.
 */
import { useSyncExternalStore } from 'react';
import { applyBall } from '../../src/shared/scoring.ts';
import type { Ball, Bucket, ChatMessage, InningsSummary, LeaderboardRow, MatchState, ServerEvent } from '../../src/shared/types.ts';
import { api } from './api.ts';

const MATCH = 'demo';
const SAVED = 'krikbuzz.match';
/** A ball arrives every 2.5 s, so this much silence means the connection is dead even if it looks open. */
const SILENCE_MS = 10_000;

export interface OverResult { cycle: number; innings: number; over: number; runs: number; bucket: Bucket }
export interface Live {
  phase: 'loading' | 'ready' | 'error';
  connection: 'connecting' | 'live' | 'offline';
  state: MatchState | null;
  balls: Ball[];
  viewers: number;
  chat: ChatMessage[];
  leaderboard: LeaderboardRow[] | null;
  overResults: OverResult[];
  summaries: InningsSummary[];
  /** When the scorecard on screen was last known to be current. */
  asOf: number;
}

class LiveMatch {
  private snap: Live = { phase: 'loading', connection: 'connecting', state: null, balls: [], viewers: 0, chat: [], leaderboard: null, overResults: [], summaries: [], asOf: 0 };
  private listeners = new Set<() => void>();
  private ws: WebSocket | null = null;
  private attempts = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private silence: ReturnType<typeof setTimeout> | undefined;
  private pendingNotify = false;
  private started = false;

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  get = () => this.snap;

  /** A replay can bring hundreds of balls at once; they are drawn together. */
  private set(patch: Partial<Live>) {
    this.snap = { ...this.snap, ...patch };
    if (this.pendingNotify) return;
    this.pendingNotify = true;
    setTimeout(() => { this.pendingNotify = false; for (const fn of this.listeners) fn(); }, 0);
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.restore();
    void this.load();
    addEventListener('online', () => this.retryNow()); // Starts again from the shortest wait.
    addEventListener('offline', () => { this.set({ connection: 'offline' }); this.ws?.close(); });
    addEventListener('visibilitychange', () => { if (document.hidden) this.save(); else if (this.snap.connection !== 'live') this.retryNow(); });
    addEventListener('pagehide', () => this.save());
    setInterval(() => this.save(), 15_000);
  }

  /** Shows a new predictor on the board. The server caches it for a second, so wait that long. */
  refreshBoard = () => setTimeout(() => void api<{ leaderboard: LeaderboardRow[] }>(`/matches/${MATCH}/leaderboard`).then((r) => this.set(r), () => {}), 1100);

  retryNow = () => { this.attempts = 0; this.reconnectNow(); };

  private reconnectNow() {
    clearTimeout(this.retry);
    if (this.ws && this.ws.readyState <= WebSocket.OPEN && this.snap.connection === 'live') return;
    if (this.loaded) this.connect(); else void this.load();
  }
  private loaded = false;

  private async load() {
    clearTimeout(this.retry);
    try {
      const head = await api<{ state: MatchState; gameStartSeq: number; match: { viewers: number } }>(`/matches/${MATCH}`);
      const [{ balls }, { messages }, { leaderboard }, { summaries }] = await Promise.all([
        api<{ balls: Ball[] }>(`/matches/${MATCH}/balls?since=${head.gameStartSeq - 1}`),
        api<{ messages: ChatMessage[] }>(`/matches/${MATCH}/chat`),
        api<{ leaderboard: LeaderboardRow[] }>(`/matches/${MATCH}/leaderboard`),
        api<{ summaries: InningsSummary[] }>(`/matches/${MATCH}/summaries`),
      ]);
      this.loaded = true;
      let { state } = head;
      for (const b of balls) if (b.seq > state.seq) state = applyBall(state, b);
      this.set({ phase: 'ready', state, balls, chat: messages, leaderboard, summaries, viewers: head.match.viewers, asOf: Date.now() });
      this.connect();
    } catch {
      this.set({ connection: 'offline', phase: this.snap.state ? 'ready' : 'error' });
      this.scheduleRetry();
    }
  }

  private scheduleRetry() {
    clearTimeout(this.retry);
    // Random spread, so that fans dropped together do not all come back in the same instant.
    const base = Math.min(8000, 500 * 2 ** this.attempts++);
    this.retry = setTimeout(() => (this.loaded ? this.connect() : void this.load()), base / 2 + Math.random() * base / 2);
  }

  private connect() {
    this.ws?.close();
    if (this.snap.connection !== 'live') this.set({ connection: navigator.onLine ? 'connecting' : 'offline' });
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=${MATCH}&since=${this.snap.state!.seq}`);
    this.ws = ws;
    this.listenForSilence(ws);
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      this.listenForSilence(ws);
      this.receive(JSON.parse(e.data as string) as ServerEvent);
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      clearTimeout(this.silence);
      this.ws = null;
      this.set({ connection: navigator.onLine ? 'connecting' : 'offline' });
      this.scheduleRetry();
    };
  }
  private listenForSilence(ws: WebSocket) {
    clearTimeout(this.silence);
    this.silence = setTimeout(() => {
      if (ws !== this.ws) return;
      this.ws = null; // close() can take a long time on a dead network, so do not wait for it.
      ws.close();
      this.set({ connection: 'connecting' });
      this.scheduleRetry();
    }, SILENCE_MS);
  }

  private reload() {
    this.loaded = false;
    this.ws?.close();
    this.ws = null;
    void this.load();
  }

  private receive(e: ServerEvent) {
    const s = this.snap;
    switch (e.type) {
      case 'hello':
        // Away for longer than the server keeps balls, or the server's data was reset: start again.
        if (e.latestSeq < s.state!.seq || (e.oldestSeq > s.state!.seq + 1)) return this.reload();
        return this.set({ viewers: e.viewers });
      case 'caught_up':
        this.attempts = 0;
        return this.set({ connection: 'live', asOf: Date.now() });
      case 'ball': {
        const state = s.state!;
        if (e.seq <= state.seq) return;
        if (e.seq !== state.seq + 1) return this.reload();
        const newGame = e.cycle !== state.cycle;
        return this.set({ state: applyBall(state, e), balls: newGame ? [...s.balls.slice(-12), e] : [...s.balls, e], asOf: Date.now() });
      }
      case 'commentary': {
        const i = s.balls.findLastIndex((b) => b.seq === e.seq);
        if (i < 0) return;
        return this.set({ balls: s.balls.with(i, { ...s.balls[i]!, commentary: e.text, commentarySource: e.source }) });
      }
      case 'chat':
        if (s.chat.some((m) => m.id === e.message.id)) return;
        return this.set({ chat: [...s.chat, e.message].slice(-200) });
      case 'leaderboard': return this.set({ leaderboard: e.leaderboard });
      case 'over_result': return this.set({ overResults: [...s.overResults, e].slice(-60) });
      case 'innings_summary': return this.set({ summaries: [e.summary, ...s.summaries].slice(0, 6) });
      case 'presence': return this.set({ viewers: e.viewers });
    }
  }

  private save() {
    const { state, balls, summaries, asOf, phase } = this.snap;
    if (phase !== 'ready' || !state) return;
    try { localStorage.setItem(SAVED, JSON.stringify({ state, balls: balls.slice(-60), summaries: summaries.slice(0, 2), asOf })); } catch { /* full or blocked */ }
  }
  private restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVED) ?? 'null');
      if (saved?.state?.innings?.length) this.snap = { ...this.snap, ...saved, phase: 'ready' };
    } catch { /* nothing usable was saved */ }
  }
}

export const live = new LiveMatch();
export const useLive = () => useSyncExternalStore(live.subscribe, live.get);
