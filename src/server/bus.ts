/**
 * How instances talk to each other: publish/subscribe, the simulator's leader lock,
 * rate limits and viewer counts. Redis when REDIS_URL is set, in-process otherwise.
 */
import { randomUUID } from 'node:crypto';
import type { Ball, ServerEvent } from '../shared/types.ts';
import type { ForcedOutcome } from './simulator-engine.ts';
import type { Log } from './log.ts';

export type BusMessage =
  | { kind: 'ball'; matchId: string; ball: Ball }
  | { kind: 'event'; matchId: string; event: Exclude<ServerEvent, Ball> }
  | { kind: 'presence'; matchId: string; instance: string; viewers: number }
  | { kind: 'simulate'; matchId: string; outcomes: (ForcedOutcome | null)[] };
export type BusHandler = (message: BusMessage, fromSelf: boolean) => void;

export interface RateResult { allowed: boolean; retryAfterMs: number }
export interface Bus {
  readonly instanceId: string;
  readonly shared: boolean;
  /** Delivers to this instance immediately, then to the others. Never throws. */
  publish(message: BusMessage): void;
  onMessage(handler: BusHandler): void;
  /** Take or renew the lock. True while this instance holds it. */
  lead(name: string, ttlMs: number): Promise<boolean>;
  resign(name: string): Promise<void>;
  /** Sliding window: at most `limit` accepted hits in any `windowMs`. */
  hit(key: string, limit: number, windowMs: number): Promise<RateResult>;
  healthy(): boolean;
  close(): Promise<void>;
}

export class MemoryLimiter {
  private hits = new Map<string, number[]>();
  hit(key: string, limit: number, windowMs: number, now = Date.now()): RateResult {
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
    const allowed = recent.length < limit;
    if (allowed) recent.push(now);
    this.hits.delete(key);
    this.hits.set(key, recent);
    if (this.hits.size > 20_000) this.hits.delete(this.hits.keys().next().value!);
    return { allowed, retryAfterMs: allowed ? 0 : Math.max(1, recent[0]! + windowMs - now) };
  }
}

export class MemoryBus implements Bus {
  readonly instanceId = randomUUID();
  readonly shared: boolean = false;
  protected handlers: BusHandler[] = [];
  protected limiter = new MemoryLimiter();
  publish(message: BusMessage) { for (const h of this.handlers) h(message, true); }
  onMessage(handler: BusHandler) { this.handlers.push(handler); }
  async lead(_name: string, _ttlMs: number) { return true; }
  async resign(_name: string) {}
  async hit(key: string, limit: number, windowMs: number) { return this.limiter.hit(key, limit, windowMs); }
  healthy() { return true; }
  async close() {}
}

const CHANNEL = 'kb:events';
const LEAD = `local owner = redis.call('GET', KEYS[1])
if not owner or owner == ARGV[1] then redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2]) return 1 end
return 0`;
const RESIGN = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
const HIT = `local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - ARGV[2])
if redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[1]) then
  redis.call('ZADD', KEYS[1], now, ARGV[3])
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 0
end
return math.max(1, redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2] + ARGV[2] - now)`;

class RedisBus extends MemoryBus {
  override readonly shared = true;
  private leading = new Set<string>();
  constructor(private cmd: import('ioredis').Redis, private sub: import('ioredis').Redis, log: Log) {
    super();
    for (const [name, client] of [['commands', cmd], ['subscriber', sub]] as const) {
      let down = false;
      client.on('error', (err: Error) => { if (!down) { down = true; log.warn({ err: err.message }, `redis ${name} connection failed`); } });
      client.on('ready', () => { if (down) log.info(`redis ${name} connection restored`); down = false; });
    }
    sub.on('message', (_channel: string, raw: string) => {
      try {
        const { from, message } = JSON.parse(raw) as { from: string; message: BusMessage };
        if (from !== this.instanceId) for (const h of this.handlers) h(message, false);
      } catch (err) { log.error({ err }, 'bad bus message'); }
    });
  }
  override publish(message: BusMessage) {
    super.publish(message);
    // If Redis is down the other instances recover missed balls from Postgres, so a lost publish is safe.
    this.cmd.publish(CHANNEL, JSON.stringify({ from: this.instanceId, message })).catch(() => {});
  }
  override async lead(name: string, ttlMs: number) {
    try {
      const ok = (await this.cmd.eval(LEAD, 1, `kb:lead:${name}`, this.instanceId, ttlMs)) === 1;
      if (ok) this.leading.add(name); else this.leading.delete(name);
      return ok;
    } catch {
      return this.leading.has(name); // Redis is down: whoever was leading carries on.
    }
  }
  override async resign(name: string) {
    this.leading.delete(name);
    await this.cmd.eval(RESIGN, 1, `kb:lead:${name}`, this.instanceId).catch(() => {});
  }
  override async hit(key: string, limit: number, windowMs: number) {
    try {
      const wait = Number(await this.cmd.eval(HIT, 1, `kb:rate:${key}`, limit, windowMs, randomUUID()));
      return { allowed: wait === 0, retryAfterMs: wait };
    } catch {
      return this.limiter.hit(key, limit, windowMs);
    }
  }
  override healthy() { return this.cmd.status === 'ready' && this.sub.status === 'ready'; }
  override async close() { this.cmd.disconnect(); this.sub.disconnect(); }
}

export async function openBus(redisUrl: string | null, log: Log): Promise<Bus> {
  if (!redisUrl) return new MemoryBus();
  const { Redis } = await import('ioredis');
  const options = { maxRetriesPerRequest: 1, connectTimeout: 5000, commandTimeout: 1500, retryStrategy: (n: number) => Math.min(n * 200, 3000) };
  const cmd = new Redis(redisUrl, { ...options, enableOfflineQueue: false });
  const sub = new Redis(redisUrl, { ...options, commandTimeout: undefined, maxRetriesPerRequest: null });
  const bus = new RedisBus(cmd, sub, log);
  const ready = new Promise<void>((resolve) => cmd.once('ready', () => resolve()));
  sub.subscribe(CHANNEL).catch((err: Error) => log.warn({ err: err.message }, 'redis subscribe failed'));
  await Promise.race([ready, new Promise((r) => setTimeout(r, 5000).unref())]);
  return bus;
}
