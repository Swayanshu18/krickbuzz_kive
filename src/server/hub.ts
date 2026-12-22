/**
 * The WebSocket hub.
 *
 * Replay without gaps or duplicates: each client has a cursor, the last seq sent to it.
 * A new client is sent log entries after its cursor in chunks and is only marked live in the same
 * tick in which its cursor reaches the end of the log. JavaScript runs that tick to completion,
 * so no ball can arrive between "caught up" and "live". Live balls skip clients still catching up,
 * because the log those clients are reading already contains them.
 */
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Ball, ServerEvent } from '../shared/types.ts';
import type { Bus } from './bus.ts';
import type { Log } from './log.ts';
import type { MatchRuntime } from './match-runtime.ts';

const REPLAY_CHUNK = 100;
const HEARTBEAT_MS = 25_000;
const PRESENCE_MS = 5_000;
/** A client this far behind on its socket is dropped; it reconnects with its last seq and catches up. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

interface Client { ws: WebSocket; match: MatchRuntime; cursor: number; live: boolean; alive: boolean }

export class Hub {
  private wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024, clientTracking: false });
  private clients = new Map<string, Set<Client>>();
  private counts = new Map<string, Map<string, { viewers: number; at: number }>>();
  private timers: NodeJS.Timeout[];
  private lastPresence = new Map<string, number>();
  private closing = false;

  constructor(private matches: Map<string, MatchRuntime>, private bus: Bus, private log: Log, private maxSockets: number) {
    for (const match of matches.values()) {
      this.clients.set(match.matchId, new Set());
      this.counts.set(match.matchId, new Map());
      match.onBall((ball, json) => this.fanOut(match.matchId, ball.seq, json));
    }
    this.timers = [
      setInterval(() => this.heartbeat(), HEARTBEAT_MS),
      setInterval(() => this.reportPresence(), PRESENCE_MS),
    ];
    for (const t of this.timers) t.unref();
  }

  attach(server: Server): void {
    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const url = new URL(req.url ?? '/', 'http://localhost');
    const refuse = (status: string): void => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    if (url.pathname !== '/ws') return refuse('404 Not Found');
    const match = this.matches.get(url.searchParams.get('matchId') ?? 'demo');
    if (!match) return refuse('404 Not Found');
    const rawSince = url.searchParams.get('since');
    if (rawSince !== null && !/^\d{1,15}$/.test(rawSince)) return refuse('400 Bad Request');
    if (this.closing || this.localTotal() >= this.maxSockets) return refuse('503 Service Unavailable');
    this.wss.handleUpgrade(req, socket, head, (ws) => this.join(ws, match, rawSince === null ? null : Number(rawSince)));
  }

  private join(ws: WebSocket, match: MatchRuntime, since: number | null): void {
    // Without `since` there is nothing to replay. A `since` from the future (a reset database) also starts live.
    const client: Client = { ws, match, cursor: Math.min(since ?? Infinity, match.latestSeq), live: false, alive: true };
    const room = this.clients.get(match.matchId)!;
    room.add(client);
    ws.on('pong', () => { client.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => room.delete(client));
    this.send(client, JSON.stringify({
      type: 'hello', matchId: match.matchId, latestSeq: match.latestSeq, oldestSeq: match.oldestSeq, viewers: this.viewers(match.matchId),
    } satisfies ServerEvent));
    this.catchUp(client);
  }

  private catchUp(client: Client): void {
    if (client.ws.readyState !== client.ws.OPEN) return;
    for (const entry of client.match.after(client.cursor, REPLAY_CHUNK)) {
      this.send(client, entry.json);
      client.cursor = entry.seq;
    }
    if (client.cursor >= client.match.latestSeq) {
      client.live = true;
      this.send(client, JSON.stringify({ type: 'caught_up', seq: client.cursor } satisfies ServerEvent));
    } else {
      setImmediate(() => this.catchUp(client)); // Let live balls and other clients run between chunks.
    }
  }

  /** `json` is serialized once per ball, not once per client. */
  private fanOut(matchId: string, seq: number, json: string): void {
    const data = Buffer.from(json);
    for (const client of this.clients.get(matchId)!) {
      if (!client.live || seq <= client.cursor) continue;
      client.cursor = seq;
      this.send(client, data);
    }
  }

  /** Chat, commentary and other events that are not part of the ball sequence. */
  broadcast(matchId: string, event: Exclude<ServerEvent, Ball>): void {
    const data = Buffer.from(JSON.stringify(event));
    for (const client of this.clients.get(matchId) ?? []) this.send(client, data);
  }

  private send(client: Client, data: string | Buffer): void {
    const { ws } = client;
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) return ws.terminate();
    ws.send(data, { binary: false });
  }

  private heartbeat(): void {
    for (const room of this.clients.values()) for (const client of room) {
      if (!client.alive) { client.ws.terminate(); continue; }
      client.alive = false;
      client.ws.ping();
    }
  }

  private localTotal() { let n = 0; for (const room of this.clients.values()) n += room.size; return n; }

  recordPresence(matchId: string, instance: string, viewers: number): void {
    this.counts.get(matchId)?.set(instance, { viewers, at: Date.now() });
  }

  /** Viewers on every instance. */
  viewers(matchId: string): number {
    let total = this.clients.get(matchId)?.size ?? 0;
    for (const [instance, c] of this.counts.get(matchId) ?? []) {
      if (instance !== this.bus.instanceId && c.at > Date.now() - PRESENCE_MS * 3) total += c.viewers;
    }
    return total;
  }

  private reportPresence(): void {
    for (const [matchId, room] of this.clients) {
      if (this.bus.shared) this.bus.publish({ kind: 'presence', matchId, instance: this.bus.instanceId, viewers: room.size });
      const viewers = this.viewers(matchId);
      if (this.lastPresence.get(matchId) === viewers) continue;
      this.lastPresence.set(matchId, viewers);
      this.broadcast(matchId, { type: 'presence', viewers });
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const t of this.timers) clearInterval(t);
    // 1012 "service restart": clients reconnect with their last seq.
    for (const room of this.clients.values()) for (const client of room) client.ws.close(1012, 'restarting');
    await new Promise((r) => setTimeout(r, 200));
    for (const room of this.clients.values()) for (const client of room) client.ws.terminate();
    this.log.info('websocket hub closed');
  }
}
