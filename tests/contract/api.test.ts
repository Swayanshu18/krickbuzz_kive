/** The required contract, tested over real HTTP and WebSocket connections with fast balls. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp, type App } from '../../src/server/app.ts';
import { loadConfig } from '../../src/server/config.ts';
import { applyBall, newMatch, pointsFor } from '../../src/shared/scoring.ts';
import type { Ball } from '../../src/shared/types.ts';

let app: App;
let base: string;
const ADMIN = { email: 'admin@test.local', password: 'admin-password-1' };

beforeAll(async () => {
  app = await createApp(loadConfig({ LOG_LEVEL: 'silent', PORT: '0', HOST: '127.0.0.1', EMBEDDED_DATA_DIR: 'memory://', BALL_INTERVAL_MS: '100', BCRYPT_COST: '4', WEB_DIR: 'none', SIMULATOR_SEED: 'contract', ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password }));
  base = `http://127.0.0.1:${await app.listen()}`;
});
afterAll(() => app.close());

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as any, headers: res.headers };
}
let n = 0;
const fan = async (name = `Fan ${++n}`) => (await call('POST', '/api/auth/signup', { email: `fan${++n}@test.local`, password: 'password-123', name })).body as { token: string; user: any };
const until = async (check: () => boolean | Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); }
};
function listen(since?: number) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  const all: any[] = [];
  ws.on('message', (d) => all.push({ ...JSON.parse(String(d)), at: Date.now() }));
  return { ws, all, balls: () => all.filter((m) => m.type === 'ball') as (Ball & { at: number })[] };
}
const expectInOrder = (balls: Ball[], from: number) => expect(balls.map((b) => b.seq)).toEqual(balls.map((_, i) => from + i));

describe('health and matches', () => {
  it('reports health exactly as the contract says', async () => expect((await call('GET', '/api/health')).body).toEqual({ status: 'ok' }));
  it('lists the demo match', async () => expect((await call('GET', '/api/matches')).body.matches[0]).toMatchObject({ id: 'demo', status: 'live' }));
  it('says where the game sits in the league, before any game has finished', async () => {
    expect((await call('GET', '/api/matches')).body.matches[0]).toMatchObject({ game: 1, season: 1, matchNo: 1, stage: 'league', venue: 'Mumbai' });
    const { status, body } = await call('GET', '/api/matches/demo/games');
    expect(status).toBe(200);
    expect(body).toMatchObject({ current: { cycle: 1, season: 1, matchNo: 1, of: 12, stage: 'league', teams: ['MON', 'JAC'], venue: 'Mumbai' }, next: { cycle: 2, stage: 'league', teams: ['KOC', 'RAN'] }, results: [], lastSeason: null });
    expect(body.table).toHaveLength(4);
    expect(body.table.every((r: any) => r.played === 0 && r.points === 0 && r.nrr === 0)).toBe(true);
    expect((await call('GET', '/api/matches/nope/games')).status).toBe(404);
  });
  it('returns 404 JSON for unknown matches and routes', async () => {
    for (const path of ['/api/matches/nope/balls', '/api/nope']) expect(await call('GET', path)).toMatchObject({ status: 404, body: { error: expect.any(String) } });
  });
});

describe('auth and roles', () => {
  it('signs up, logs in and identifies the user', async () => {
    const signup = await call('POST', '/api/auth/signup', { email: ' New@Test.local ', password: 'password-123', name: 'New Fan', role: 'admin' });
    expect(signup).toMatchObject({ status: 201, body: { token: expect.any(String), user: { email: 'new@test.local', name: 'New Fan', role: 'fan' } } });
    expect(JSON.stringify(signup.body)).not.toContain('hash');
    const login = await call('POST', '/api/auth/login', { email: 'NEW@test.local', password: 'password-123' });
    expect(login.status).toBe(200);
    expect((await call('GET', '/api/auth/me', undefined, login.body.token)).body.user).toEqual(login.body.user);
  });
  it('rejects bad input, duplicates and wrong passwords', async () => {
    const good = { email: 'dup@test.local', password: 'password-123', name: 'Dup' };
    await call('POST', '/api/auth/signup', good);
    expect((await call('POST', '/api/auth/signup', good)).status).toBe(409);
    for (const bad of [{ ...good, email: 'nope' }, { ...good, password: 'short' }, { ...good, name: ' ' }, {}]) expect((await call('POST', '/api/auth/signup', bad)).status).toBe(400);
    expect((await call('POST', '/api/auth/login', { ...good, password: 'wrong-password' })).status).toBe(401);
    expect((await call('POST', '/api/auth/login', { email: 'ghost@test.local', password: 'password-123' })).status).toBe(401);
  });
  it('rejects missing, forged and unsigned tokens', async () => {
    const forged = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"sub":"x","role":"admin"}').toString('base64url')}.`;
    for (const token of [undefined, 'junk', forged]) expect((await call('GET', '/api/auth/me', undefined, token)).status).toBe(401);
  });
  it('allows only an admin to simulate', async () => {
    const { token } = await fan();
    const path = '/api/matches/demo/simulate';
    expect((await call('POST', path, {})).status).toBe(401);
    expect((await call('POST', path, {}, token)).status).toBe(403);
    const admin = (await call('POST', '/api/auth/login', ADMIN)).body;
    expect(admin.user.role).toBe('admin');
    const res = await call('POST', path, { outcome: 'six' }, admin.token);
    expect(res).toMatchObject({ status: 200, body: { balls: [{ type: 'ball', runsBat: 6 }] } });
  });
});

describe('live feed', () => {
  it('returns every ball after since, and the score can be rebuilt from them', async () => {
    await until(() => app.match.latestSeq > 12);
    const all = (await call('GET', '/api/matches/demo/balls?since=0')).body.balls as Ball[];
    expectInOrder(all, 1);
    const rebuilt = all.reduce(applyBall, newMatch('demo', 1, 20)).innings.at(-1)!;
    expect(all.at(-1)!.score).toMatchObject({ runs: rebuilt.runs, wickets: rebuilt.wickets, legalBalls: rebuilt.legalBalls });
    const tail = (await call('GET', '/api/matches/demo/balls?since=5')).body.balls as Ball[];
    expect(tail[0]!.seq).toBe(6);
    expect((await call('GET', '/api/matches/demo/balls?since=99999999')).body).toEqual({ balls: [] });
    expect((await call('GET', '/api/matches/demo/balls?since=abc')).status).toBe(400);
  });
  it('adds commentary to every ball after it is out', async () => {
    const { ws, all, balls } = listen();
    await until(() => balls().length >= 5 && all.filter((m) => m.type === 'commentary').length >= 5);
    ws.close();
    const first = balls()[0]!;
    expect(first.commentary).toBeNull();
    expect(all.find((m) => m.type === 'commentary' && m.seq === first.seq).text).toEqual(expect.any(String));
    const stored = (await call('GET', `/api/matches/demo/balls?since=${first.seq - 1}`)).body.balls[0];
    expect(stored.commentary).toEqual(expect.any(String));
  });
});

describe('realtime', () => {
  it('sends every ball to 50 clients within a second, in order', async () => {
    const clients = Array.from({ length: 50 }, () => listen());
    await until(() => clients.every((c) => c.balls().length >= 12));
    for (const c of clients) c.ws.close();
    const slowest = Math.max(...clients.flatMap((c) => c.balls().map((b) => b.at - b.ts)));
    for (const c of clients) expectInOrder(c.balls(), c.balls()[0]!.seq);
    expect(slowest).toBeLessThan(1000);
  });
  it('replays missed balls in order before live ones, with no gap and no repeat', async () => {
    const first = listen(0);
    await until(() => first.balls().length > 5);
    first.ws.terminate();
    const last = first.balls().at(-1)!.seq;
    await until(() => app.match.latestSeq > last + 8);
    const again = listen(last);
    await until(() => again.balls().length > 20);
    again.ws.close();
    expectInOrder(again.balls(), last + 1);
  });
  it('stays in order when many clients join at random moments', async () => {
    const joined: ReturnType<typeof listen>[] = [];
    for (let i = 0; i < 40; i++) { joined.push(listen(1)); await new Promise((r) => setTimeout(r, 7)); }
    const goal = app.match.latestSeq + 5;
    await until(() => joined.every((c) => (c.balls().at(-1)?.seq ?? 0) >= goal));
    for (const c of joined) { c.ws.close(); expectInOrder(c.balls(), 2); }
  });
  it('refuses an unknown match and a bad since', async () => {
    for (const [query, status] of [['matchId=nope', 404], ['matchId=demo&since=-1', 400], ['matchId=demo&since=x', 400]] as const) {
      const code = await new Promise((r) => { const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?${query}`); ws.on('unexpected-response', (_q, res) => r(res.statusCode)); ws.on('error', () => {}); });
      expect(code).toBe(status);
    }
  });
});

describe('predictions', () => {
  const path = '/api/matches/demo/predictions';
  const next = async () => (await call('GET', '/api/matches/demo')).body.nextOver as { innings: number; over: number };
  it('takes one prediction per fan per over, even when sent at the same moment', async () => {
    const { token } = await fan();
    await until(async () => (await next()).over < 18);
    const { innings, over } = await next();
    const target = { innings, over: over + 1 };
    const tries = await Promise.all((['0-5', '6-10', '11+', '6-10'] as const).map((bucket) => call('POST', path, { ...target, bucket }, token)));
    expect(tries.map((t) => t.status).sort()).toEqual([201, 409, 409, 409]);
  });
  it('locks an over that has started', async () => {
    const { token } = await fan();
    const ball = app.match.lastBall!;
    expect(await call('POST', path, { innings: ball.innings, over: ball.over, bucket: '0-5' }, token)).toMatchObject({ status: 409, body: { code: 'over_locked' } });
  });
  it('rejects bad input and strangers', async () => {
    const { token } = await fan();
    expect((await call('POST', path, { innings: 1, over: 5, bucket: '0-5' })).status).toBe(401);
    for (const bad of [{ innings: 1, over: 5, bucket: '7-9' }, { innings: 1, bucket: '0-5' }, { innings: 1, over: '5', bucket: '0-5' }]) expect((await call('POST', path, bad, token)).status).toBe(400);
  });
  it('scores the over when it ends and updates the leaderboard live', async () => {
    const [a, b, c] = await Promise.all([fan('Ana'), fan('Bo'), fan('Cy')]);
    const feed = listen();
    await until(async () => (await next()).over < 17);
    const { innings, over } = await next();
    const target = { innings, over: over + 1 };
    const picks = [[a, '0-5'], [b, '6-10'], [c, '11+']] as const;
    for (const [f, bucket] of picks) expect((await call('POST', path, { ...target, bucket }, f!.token)).status).toBe(201);
    await until(() => feed.all.some((m) => m.type === 'over_result' && m.innings === innings && m.over === target.over));
    const result = feed.all.find((m) => m.type === 'over_result' && m.innings === innings && m.over === target.over);
    const bowled = feed.balls().filter((x) => x.innings === innings && x.over === target.over);
    expect(result.runs).toBe(bowled.reduce((t, x) => t + x.runs, 0));
    await until(() => feed.all.some((m) => m.type === 'leaderboard' && m.leaderboard.length));
    feed.ws.close();
    const { leaderboard } = (await call('GET', '/api/matches/demo/leaderboard')).body;
    for (const [f, bucket] of picks) {
      const points = pointsFor(bucket, result.runs);
      expect((await call('GET', `${path}/me`, undefined, f!.token)).body).toMatchObject({ points, predictions: [{ bucket, points, actualRuns: result.runs }] });
      expect(leaderboard.find((r: any) => r.userId === f!.user.id).points).toBe(points);
    }
    const points = leaderboard.map((r: any) => r.points);
    expect(points).toEqual([...points].sort((x, y) => y - x));
  });
});

describe('chat', () => {
  const path = '/api/matches/demo/chat';
  it('delivers a message to everyone and keeps it', async () => {
    const { token, user } = await fan('Chatty');
    const viewers = [listen(), listen()];
    await until(() => viewers.every((v) => v.all.length > 0));
    expect((await call('POST', path, { text: '  What a match! <b>hi</b> ' }, token)).status).toBe(201);
    await until(() => viewers.every((v) => v.all.some((m) => m.type === 'chat')));
    for (const v of viewers) { expect(v.all.find((m) => m.type === 'chat').message).toMatchObject({ text: 'What a match! <b>hi</b>', name: 'Chatty', userId: user.id }); v.ws.close(); }
    expect((await call('GET', path)).body.messages.at(-1).text).toBe('What a match! <b>hi</b>');
  });
  it('allows five messages in ten seconds', async () => {
    const { token } = await fan();
    const statuses = await Promise.all(Array.from({ length: 8 }, (_, i) => call('POST', path, { text: `message ${i}` }, token)));
    expect(statuses.map((s) => s.status).sort()).toEqual([201, 201, 201, 201, 201, 429, 429, 429]);
    expect(statuses.find((s) => s.status === 429)!.headers.get('retry-after')).toMatch(/^\d+$/);
  });
  it('blocks abuse with 422 and never shows it', async () => {
    const { token } = await fan();
    expect((await call('POST', path, { text: 'you are a fucking idiot' }, token)).status).toBe(422);
    expect(JSON.stringify((await call('GET', path)).body)).not.toContain('idiot');
  });
  it('rejects empty, long and anonymous messages', async () => {
    const { token } = await fan();
    for (const text of ['', '   ', 'x'.repeat(281), 5]) expect((await call('POST', path, { text }, token)).status).toBe(400);
    expect((await call('POST', path, { text: 'hi' })).status).toBe(401);
  });
});

describe('ask and alerts', () => {
  it('answers from the match and refuses the rest', async () => {
    const { token } = await fan();
    const good = await call('POST', '/api/matches/demo/ask', { question: 'Who is the top scorer?' }, token);
    expect(good).toMatchObject({ status: 200, body: { answer: expect.any(String), grounded: true } });
    expect((await call('POST', '/api/matches/demo/ask', { question: 'Who won the 2011 World Cup?' }, token)).body.grounded).toBe(false);
    expect((await call('POST', '/api/matches/demo/ask', { question: '' }, token)).status).toBe(400);
  });
  it('accepts only real push services', async () => {
    const { token } = await fan();
    const keys = { p256dh: 'k', auth: 'a' };
    for (const endpoint of ['http://169.254.169.254/latest', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x']) {
      expect((await call('POST', '/api/matches/demo/push', { endpoint, keys }, token)).status).toBe(400);
    }
    expect((await call('GET', '/api/push/key')).body.publicKey).toMatch(/^[\w-]{80,}$/);
  });
});
