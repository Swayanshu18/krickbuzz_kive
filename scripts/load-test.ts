/**
 * Checks the realtime promise against a running server, local or deployed:
 *   npm run load -- https://your-app.onrender.com [clients=50] [seconds=30]
 *
 * Every client must get every ball, in order, within 1 second. A fifth of them then drop off,
 * miss some balls, and must get exactly those back when they reconnect.
 * Delay is measured from the server's timestamp and corrected for clock difference with /api/health.
 */
import WebSocket from 'ws';

const base = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
const count = Number(process.argv[3] ?? 50);
const seconds = Number(process.argv[4] ?? 30);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Seen { seq: number; delay: number; spreadAt: number }
class Client {
  seen: Seen[] = [];
  replayed: number[] = [];
  latest = 0;
  private ws!: WebSocket;
  private caughtUp = false;
  constructor(private offset: () => number) {}
  open(since?: number): Promise<void> {
    this.caughtUp = false;
    this.ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
    this.ws.on('message', (raw) => {
      const now = Date.now();
      const m = JSON.parse(String(raw));
      if (m.type === 'caught_up') this.caughtUp = true;
      if (m.type !== 'ball') return;
      if (this.latest && m.seq !== this.latest + 1) throw new Error(`Expected ball ${this.latest + 1}, got ${m.seq}`);
      this.latest = m.seq;
      if (this.caughtUp) this.seen.push({ seq: m.seq, delay: now + this.offset() - m.ts, spreadAt: now });
      else this.replayed.push(m.seq);
    });
    return new Promise((resolve, reject) => { this.ws.once('open', () => resolve()); this.ws.once('error', reject); });
  }
  drop() { this.ws.terminate(); }
}

async function clockOffset(): Promise<number> {
  // The Date header has 1 s resolution, so take the tightest bounds over several requests.
  let lo = -Infinity; let hi = Infinity;
  for (let i = 0; i < 12; i++) {
    const sent = Date.now();
    const res = await fetch(`${base}/api/health`);
    const received = Date.now();
    const server = Date.parse(res.headers.get('date')!);
    lo = Math.max(lo, server - received);
    hi = Math.min(hi, server + 999 - sent);
    await wait(90);
  }
  return lo <= hi ? Math.max(lo, Math.min(hi, 0)) : (lo + hi) / 2; // 0 when the clocks already agree.
}

const offset = await clockOffset();
console.log(`${count} clients, ${seconds} s, ${base} (clock difference ${Math.round(offset)} ms)`);
const clients = Array.from({ length: count }, () => new Client(() => offset));
await Promise.all(clients.map((c) => c.open()));
await wait((seconds * 1000) / 2);

const leavers = clients.slice(0, Math.max(1, Math.floor(count / 5)));
const left = leavers.map((c) => c.latest);
for (const c of leavers) c.drop();
await wait(Math.min(9000, seconds * 250));
const now = Math.max(...clients.map((c) => c.latest));
await Promise.all(leavers.map((c, i) => c.open(left[i])));
await wait((seconds * 1000) / 4 + 500);

const delays = clients.flatMap((c) => c.seen.map((s) => s.delay)).sort((a, b) => a - b);
const at = (p: number) => Math.round(delays[Math.min(delays.length - 1, Math.floor(delays.length * p))]!);
const arrivals = new Map<number, number[]>();
for (const c of clients) for (const s of c.seen) arrivals.set(s.seq, [...(arrivals.get(s.seq) ?? []), s.spreadAt]);
const spread = Math.max(...[...arrivals.values()].map((t) => Math.max(...t) - Math.min(...t)));
const last = Math.max(...clients.map((c) => c.latest));
const behind = clients.filter((c) => c.latest < last - 1).length;
const missed = leavers.filter((c, i) => { const want = now - left[i]!; return c.replayed.length < want || c.replayed[0] !== left[i]! + 1; }).length;

console.log(`balls seen        ${arrivals.size}`);
console.log(`delay             p50 ${at(0.5)} ms, p99 ${at(0.99)} ms, max ${at(1)} ms`);
console.log(`first to last fan ${spread} ms apart at most`);
console.log(`reconnects        ${leavers.length} clients, ${leavers.length - missed} got every missed ball (${leavers[0]!.replayed.length} each)`);
const ok = arrivals.size > 0 && at(1) < 1000 && behind === 0 && missed === 0;
console.log(ok ? 'PASS' : `FAIL (${behind} behind, ${missed} incomplete replays)`);
process.exit(ok ? 0 : 1);
