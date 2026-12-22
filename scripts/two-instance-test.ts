/**
 * Runs two instances that share one Postgres and one Redis, then checks:
 *   1. one bowler, and both instances show the same unbroken sequence
 *   2. chat sent to one instance reaches fans on the other
 *   3. rate limits are shared
 *   4. when the bowling instance is killed, the other takes over without a gap or a repeat
 *
 *   REDIS_URL=redis://localhost:6379 npm run test:scale
 * Uses DATABASE_URL if set, otherwise starts a throwaway Postgres.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const redis = process.env.REDIS_URL ?? 'redis://localhost:6379';
let database = process.env.DATABASE_URL;
let stopDatabase = async () => {};
if (!database) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = mkdtempSync(join(tmpdir(), 'kb-pg-'));
  const pg = new EmbeddedPostgres({ databaseDir: dir, port: 5544, user: 'postgres', password: 'local-test-only', persistent: false, onLog: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('krikbuzz');
  database = 'postgres://postgres:local-test-only@localhost:5544/krikbuzz';
  stopDatabase = async () => { await pg.stop(); rmSync(dir, { recursive: true, force: true }); };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const checks: [string, boolean][] = [];
const check = (name: string, ok: boolean) => { checks.push([name, ok]); console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}`); };
const until = async (test: () => boolean | Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await test()) return true; } catch { /* not up yet */ } await wait(50); }
  return false;
};

function start(port: number): ChildProcess {
  const child = spawn(process.execPath, ['dist/server.js'], {
    env: { ...process.env, PORT: String(port), DATABASE_URL: database, REDIS_URL: redis, BALL_INTERVAL_MS: '400', LOG_LEVEL: 'warn', JWT_SECRET: 'shared-secret-for-the-two-instance-test' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  child.stdout!.on('data', (d) => process.env.VERBOSE && process.stdout.write(`[${port}] ${d}`));
  return child;
}
const ports = [4101, 4102] as const;
const url = (i: number) => `http://localhost:${ports[i]}`;
const ready = async (i: number) => (await (await fetch(`${url(i)}/api/ready`)).json()) as { bowling: boolean; latestSeq: number; redis: string };
function watch(i: number) {
  const events: any[] = [];
  const ws = new WebSocket(`ws://localhost:${ports[i]}/ws?matchId=demo&since=0`);
  ws.on('message', (d) => events.push(JSON.parse(String(d))));
  ws.on('error', () => {});
  return { events, seqs: () => events.filter((e) => e.type === 'ball').map((e) => e.seq as number), close: () => ws.close() };
}
const unbroken = (seqs: number[]) => seqs.length > 0 && seqs.every((s, k) => s === k + 1);
const post = (i: number, path: string, body: unknown, token?: string) => fetch(url(i) + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

const servers = [start(ports[0]), start(ports[1])]; // Together, so the schema lock is tested too.
let failed = true;
try {
  check('both instances start and reach Redis', await until(async () => (await ready(0)).redis === 'ok' && (await ready(1)).redis === 'ok'));
  await until(async () => (await ready(0)).bowling || (await ready(1)).bowling);
  const fans = [watch(0), watch(1)];
  await until(() => fans.every((f) => f.seqs().length > 10));
  check('exactly one instance is bowling', (await ready(0)).bowling !== (await ready(1)).bowling);
  check('both see the same unbroken sequence', fans.every((f) => unbroken(f.seqs())));

  const { token } = (await (await post(0, '/api/auth/signup', { email: `fan${Date.now()}@example.com`, password: 'password-123', name: 'Fan' })).json()) as { token: string };
  await post(0, '/api/matches/demo/chat', { text: 'hello from the first instance' }, token);
  check('chat crosses from one instance to the other', await until(() => fans[1]!.events.some((e) => e.type === 'chat'), 2000));
  const codes = await Promise.all(Array.from({ length: 8 }, (_, k) => post(k % 2, '/api/matches/demo/chat', { text: `message ${k}` }, token).then((r) => r.status)));
  check('the chat limit is shared by both instances', codes.filter((c) => c === 201).length === 4);
  check('viewers are counted across instances', await until(() => fans.every((f) => f.events.filter((e) => e.type === 'presence').at(-1)?.viewers === 2), 12_000));

  const bowling = (await ready(0)).bowling ? 0 : 1;
  const other = 1 - bowling;
  const before = fans[other]!.seqs().length;
  const killedAt = Date.now();
  servers[bowling]!.kill('SIGKILL');
  const tookOver = await until(() => fans[other]!.seqs().length > before + 5, 25_000);
  check(`the other instance takes over after a crash (${((Date.now() - killedAt) / 1000).toFixed(1)} s to 6 more balls)`, tookOver);
  check('the sequence is still unbroken after the takeover', unbroken(fans[other]!.seqs()));
  const late = watch(other);
  await until(() => late.seqs().length >= before);
  check('a fan who reconnects to the survivor can replay everything', unbroken(late.seqs()));
  for (const f of [...fans, late]) f.close();
  failed = checks.some(([, ok]) => !ok);
} finally {
  for (const s of servers) s.kill('SIGKILL');
  await wait(300);
  await stopDatabase();
}
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
