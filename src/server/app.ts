/** Wires the services together and defines the HTTP API. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify, { LogController, type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { champion, finalists, fixtureInfo, fixtureOf, placeOf, pointsTable, resultOf, seasonStart, SEASON_GAMES } from '../shared/league.ts';
import { bucketFor, currentInnings, finishedOver, nextOpenOver, scoreOf } from '../shared/scoring.ts';
import { team } from '../shared/teams.ts';
import { BUCKETS, type GameResult, type InningsSummary, type League, type MatchState } from '../shared/types.ts';
import { Ask } from './ai/ask.ts';
import { Commentator } from './ai/commentary.ts';
import { Llm } from './ai/llm.ts';
import { writeSummary } from './ai/summary.ts';
import { Auth } from './auth.ts';
import { openBus } from './bus.ts';
import { Chat } from './chat.ts';
import type { Config } from './config.ts';
import { openDb } from './db.ts';
import { HttpError } from './errors.ts';
import { Hub } from './hub.ts';
import { MatchRuntime } from './match-runtime.ts';
import { Predictions } from './predictions.ts';
import { isPushEndpoint, Push } from './push.ts';
import { Simulator, type BowledBall } from './simulator.ts';

const DEMO = 'demo';
/** How many finished games the results list shows. */
const RECENT_RESULTS = 5;
const OUTCOMES = ['dot', 'single', 'four', 'six', 'wicket', 'wide', 'noball'] as const;

const body = {
  signup: z.object({
    email: z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.')),
    // bcrypt ignores everything after 72 bytes, so longer passwords are refused instead of silently cut.
    password: z.string().min(8, 'Use at least 8 characters for the password.').refine((p) => Buffer.byteLength(p) <= 72, 'Use at most 72 characters for the password.'),
    name: z.string().trim().min(1, 'Enter your name.').max(40, 'Use at most 40 characters for your name.'),
  }),
  login: z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) }),
  prediction: z.object({
    innings: z.number().int(), over: z.number().int(),
    bucket: z.enum(BUCKETS, `Pick one of these: ${BUCKETS.join(', ')}.`),
  }),
  chat: z.object({ text: z.string().trim().min(1, 'Write a message first.').max(280, 'Keep messages to 280 characters.') }),
  ask: z.object({ question: z.string().trim().min(1, 'Ask a question first.').max(300, 'Keep questions to 300 characters.') }),
  simulate: z.object({ outcome: z.enum(OUTCOMES).optional(), count: z.number().int().min(1).max(6).default(1) }),
  push: z.object({
    endpoint: z.string().max(1000).refine(isPushEndpoint, 'That is not a known push service.'),
    keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  }),
  unpush: z.object({ endpoint: z.string().max(1000) }),
};
function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const r = schema.safeParse(input ?? {});
  if (r.success) return r.data;
  const issue = r.error.issues[0]!;
  const field = issue.path.join('.');
  throw new HttpError(400, 'invalid', issue.message.startsWith('Invalid input') ? `${field || 'Body'}: ${issue.message}` : issue.message, { field });
}

export interface App { fastify: FastifyInstance; simulator: Simulator; match: MatchRuntime; hub: Hub; listen(): Promise<number>; close(): Promise<void> }

export async function createApp(config: Config, options: { fetcher?: typeof fetch } = {}): Promise<App> {
  const fastify = Fastify({
    logger: config.logLevel === 'silent' ? false : { level: config.logLevel },
    logController: new LogController({ disableRequestLogging: true }), bodyLimit: 16 * 1024, trustProxy: (_address, hop) => hop < config.trustProxyHops,
    forceCloseConnections: true,
  });
  const log = fastify.log;
  const db = await openDb(config, log);
  const bus = await openBus(config.redisUrl, log);
  await db.query('INSERT INTO matches (id, title, overs) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET overs = EXCLUDED.overs', [DEMO, 'Demo T20', config.oversPerInnings]);

  const match = new MatchRuntime(db, DEMO, 'Demo T20', config.oversPerInnings, config.keepCycles, log);
  await match.load();
  const matches = new Map([[DEMO, match]]);
  const auth = new Auth(db, config);
  await auth.seedAdmin();
  const llm = new Llm(config.llm, log, options.fetcher);
  const predictions = new Predictions(db);
  const chat = new Chat(db, bus, llm);
  const ask = new Ask(llm);
  const push = new Push(db, config, log);
  await push.init();
  const hub = new Hub(matches, bus, log, config.maxSockets);
  const commentator = new Commentator({
    db, llm, log, viewers: (id) => hub.viewers(id),
    publish: (matchId, seq, text, source) => bus.publish({ kind: 'event', matchId, event: { type: 'commentary', seq, text, source } }),
  });
  await commentator.loadBank();

  // ---- The league: results outlive their balls, so the table and the last few scorecards can be shown. ----
  let leagueCache: { cycle: number; at: number; value: Promise<League> } | null = null;
  const recordResult = async (state: MatchState, endedAt: number) => {
    await db.query('INSERT INTO match_results (match_id, cycle, data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [DEMO, state.cycle, JSON.stringify(resultOf(state, endedAt))]);
    leagueCache = null;
  };
  // Games that finished before results were kept, or while this instance was down.
  for (const game of match.finishedGames()) await recordResult(game.state, game.endedAt);
  /**
   * Kept results from `fromCycle` on, newest first. The season and match number are worked out from the game number
   * rather than read from the row, and a row with no stage is a league game: rows written before seasons had a final
   * numbered the season differently.
   */
  const keptResults = async (matchId: string, fromCycle: number): Promise<GameResult[]> =>
    (await db.query<{ data: GameResult }>('SELECT data FROM match_results WHERE match_id = $1 AND cycle >= $2 ORDER BY cycle DESC', [matchId, fromCycle]))
      .map(({ data }) => ({ ...data, season: placeOf(data.cycle).season, matchNo: placeOf(data.cycle).matchNo, stage: data.stage ?? 'league' }));
  /** The sides of the final: the top two once the last league game is in the table. */
  const pickFinalists = async (lastLeagueGame: MatchState): Promise<[string, string]> => {
    await recordResult(lastLeagueGame, match.lastBallAt);
    return finalists(await keptResults(DEMO, seasonStart(lastLeagueGame.cycle)), placeOf(lastLeagueGame.cycle).season);
  };
  /** Shared by everyone who asks within two seconds: at the end of a game every fan asks at once. */
  const league = (m: MatchRuntime): Promise<League> => {
    const cycle = m.state.cycle;
    if (leagueCache && leagueCache.cycle === cycle && Date.now() - leagueCache.at < 2000) return leagueCache.value;
    const current = fixtureOf(m.state);
    const value = keptResults(m.matchId, seasonStart(cycle) - SEASON_GAMES)
      .then((all): League => {
        const winner = champion(all, current.season - 1);
        return {
          current, next: fixtureInfo(cycle + 1),
          results: all.slice(0, RECENT_RESULTS).map((r) => ({ ...r, scorecard: m.gameState(r.cycle) !== null })),
          table: pointsTable(all, current.season),
          lastSeason: winner ? { season: current.season - 1, winner } : null,
        };
      });
    const entry = { cycle, at: Date.now(), value };
    leagueCache = entry;
    value.catch(() => { if (leagueCache === entry) leagueCache = null; });
    return value;
  };

  const publishBoard = async () => bus.publish({ kind: 'event', matchId: DEMO, event: { type: 'leaderboard', leaderboard: (await predictions.leaderboard(DEMO)).slice(0, 20) } });

  /** Everything that follows a ball. It runs after the ball is out, so none of it can delay the feed. */
  async function afterBall({ ball, before, after }: BowledBall): Promise<void> {
    commentator.enqueue(ball);
    // Kept before the slower work below, so the result is there when fans ask for it at the next ball.
    if (after.result) void recordResult(after, ball.ts).catch((err) => log.error({ err, cycle: after.cycle }, 'could not keep the result'));
    if (ball.wicket) void push.wicket(ball).catch((err) => log.warn({ err }, 'wicket alerts failed'));
    const inn = currentInnings(after);
    const over = finishedOver(after);
    if (over) {
      const key = { cycle: after.cycle, innings: inn.number, over: over.over, runs: over.runs };
      await predictions.settleOver({ matchId: DEMO, ...key });
      bus.publish({ kind: 'event', matchId: DEMO, event: { type: 'over_result', ...key, bucket: bucketFor(over.runs) } });
      if (inn.closed) await predictions.closeInnings(DEMO, after.cycle, inn.number);
      await publishBoard();
    }
    if (inn.closed) {
      const summary = await writeSummary(llm, after, inn);
      await db.query('INSERT INTO innings_summaries (match_id, cycle, innings, data) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [DEMO, summary.cycle, summary.innings, JSON.stringify(summary)]);
      bus.publish({ kind: 'event', matchId: DEMO, event: { type: 'innings_summary', summary } });
    }
    if (ball.cycle !== before.cycle) {
      const oldest = ball.cycle - config.keepCycles;
      await db.query('DELETE FROM balls WHERE match_id = $1 AND cycle < $2', [DEMO, oldest]);
      await db.query('DELETE FROM innings_summaries WHERE match_id = $1 AND cycle < $2', [DEMO, oldest]);
      // This season and the one before it are enough for the table and for naming the last winner.
      await db.query('DELETE FROM match_results WHERE match_id = $1 AND cycle < $2', [DEMO, seasonStart(ball.cycle) - SEASON_GAMES]);
      await db.query(`DELETE FROM chat_messages WHERE match_id = $1 AND created_at < now() - interval '7 days'`, [DEMO]);
    }
  }

  const simulator = new Simulator({
    db, bus, match, log, intervalMs: config.ballIntervalMs, seed: config.simulatorSeed,
    onBowled: (b) => void afterBall(b).catch((err) => log.error({ err, seq: b.ball.seq }, 'work after the ball failed')),
    onLead: async () => { await predictions.recover(match.state); await publishBoard(); },
    finalists: pickFinalists,
  });
  const bankTimer = setInterval(() => { if (simulator.leading) void commentator.refillBank().catch((err) => log.warn({ err }, 'bank refill failed')); }, 20_000);
  bankTimer.unref();

  bus.onMessage((m, fromSelf) => {
    const runtime = matches.get(m.matchId);
    if (!runtime) return;
    switch (m.kind) {
      case 'ball': runtime.ingest(m.ball); break;
      case 'event':
        if (m.event.type === 'commentary') runtime.setCommentary(m.event.seq, m.event.text, m.event.source);
        hub.broadcast(m.matchId, m.event);
        break;
      case 'presence': hub.recordPresence(m.matchId, m.instance, m.viewers); break;
      case 'simulate': if (!fromSelf && simulator.leading) void simulator.inject(m.outcomes).catch((err) => log.error({ err }, 'admin ball failed')); break;
    }
  });

  // ---- HTTP ----
  await fastify.register(cors, { origin: config.corsOrigins ?? '*', maxAge: 86_400 }); // Bearer tokens, no cookies: any origin is safe.
  fastify.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'strict-origin-when-cross-origin').header('x-frame-options', 'DENY');
    if (config.production) reply.header('strict-transport-security', 'max-age=31536000');
    reply.header('content-security-policy', "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });
  fastify.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof HttpError) {
      if (err.status === 429 && err.extra.retryAfter) reply.header('retry-after', String(err.extra.retryAfter));
      return reply.status(err.status).send({ error: err.message, code: err.code, ...err.extra });
    }
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message, code: 'invalid' });
    req.log.error({ err, url: req.url }, 'request failed');
    return reply.status(500).send({ error: 'Something went wrong on our side. Try again.', code: 'internal' });
  });

  type WithMatch = { Params: { id: string } };
  const find = (req: FastifyRequest<WithMatch>) => {
    const m = matches.get(req.params.id);
    if (!m) throw new HttpError(404, 'no_match', 'There is no match with that id.');
    return m;
  };
  const limit = async (key: string, max: number, windowMs: number, message: string) => {
    const r = await bus.hit(key, max, windowMs);
    if (!r.allowed) throw new HttpError(429, 'rate_limited', message, { retryAfter: Math.ceil(r.retryAfterMs / 1000) });
  };
  const overview = (m: MatchRuntime) => ({
    id: m.matchId, title: m.title, status: 'live' as const, game: m.state.cycle,
    season: placeOf(m.state.cycle).season, matchNo: placeOf(m.state.cycle).matchNo, stage: placeOf(m.state.cycle).stage, venue: fixtureOf(m.state).venue,
    teams: m.state.teams.map((code) => ({ code, name: team(code).name })),
    score: scoreOf(m.state), result: m.state.result, latestSeq: m.latestSeq, viewers: hub.viewers(m.matchId),
  });

  fastify.get('/api/health', async () => ({ status: 'ok' }));
  fastify.get('/api/ready', async (_req, reply) => {
    const database = await db.query('SELECT 1 AS ok').then(() => true, () => false);
    const lastBallAgeMs = Date.now() - match.lastBallAt;
    const ok = database && (!config.simulatorEnabled || lastBallAgeMs < Math.max(15_000, config.ballIntervalMs * 6));
    return reply.status(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'degraded', database: database ? db.kind : 'down', redis: bus.shared ? (bus.healthy() ? 'ok' : 'down') : 'off',
      ai: llm.enabled ? 'on' : 'off', bowling: simulator.leading, latestSeq: match.latestSeq, lastBallAgeMs, viewers: hub.viewers(DEMO),
    });
  });

  fastify.post('/api/auth/signup', async (req, reply) => {
    await limit(`signup:${req.ip}`, config.signupsPerMinutePerIp, 60_000, 'Too many sign-ups from this network. Try again in a minute.');
    return reply.status(201).send(await auth.signup(parse(body.signup, req.body)));
  });
  fastify.post('/api/auth/login', async (req) => {
    const input = parse(body.login, req.body);
    await limit(`login:${req.ip}:${input.email}`, 10, 60_000, 'Too many attempts. Try again in a minute.');
    return auth.login(input);
  });
  fastify.get('/api/auth/me', async (req) => ({ user: await auth.authenticate(req.headers.authorization) }));

  fastify.get('/api/matches', async () => ({ matches: [...matches.values()].map(overview) }));
  fastify.get<WithMatch>('/api/matches/:id', async (req) => {
    const m = find(req);
    return { match: overview(m), state: m.state, gameStartSeq: m.gameStartSeq, nextOver: nextOpenOver(m.state) };
  });
  fastify.get<WithMatch & { Querystring: { since?: string } }>('/api/matches/:id/balls', async (req, reply) => {
    const m = find(req);
    const since = req.query.since ?? '0';
    if (!/^\d{1,15}$/.test(since)) throw new HttpError(400, 'invalid', 'since must be a whole number.');
    // Joined from ball JSON that is already serialized: no database query and no re-encoding.
    const balls = m.after(Number(since));
    return reply.type('application/json; charset=utf-8').send(`{"balls":[${balls.map((b) => b.json).join(',')}]}`);
  });
  fastify.get<WithMatch>('/api/matches/:id/summaries', async (req) => {
    const rows = await db.query<{ data: InningsSummary }>('SELECT data FROM innings_summaries WHERE match_id = $1 ORDER BY cycle DESC, innings DESC LIMIT 4', [find(req).matchId]);
    return { summaries: rows.map((r) => r.data) };
  });
  fastify.get<WithMatch>('/api/matches/:id/games', async (req) => league(find(req)));
  fastify.get<{ Params: { id: string; cycle: string } }>('/api/matches/:id/games/:cycle', async (req) => {
    const m = find(req);
    if (!/^\d{1,9}$/.test(req.params.cycle)) throw new HttpError(400, 'invalid', 'The game number must be a whole number.');
    const state = m.gameState(Number(req.params.cycle));
    if (!state) throw new HttpError(404, 'no_game', 'The scorecard of that game is not kept any more.');
    const game = (await keptResults(m.matchId, state.cycle)).find((r) => r.cycle === state.cycle) ?? null;
    return { game, state };
  });
  fastify.post<WithMatch>('/api/matches/:id/simulate', async (req, reply) => {
    await auth.requireAdmin(req.headers.authorization);
    find(req);
    const { outcome, count } = parse(body.simulate, req.body);
    const outcomes = Array.from({ length: count }, () => outcome ?? null);
    if (simulator.leading) return { balls: await simulator.inject(outcomes) };
    if (!bus.shared) throw new HttpError(503, 'not_ready', 'The simulator is starting. Try again in a moment.');
    bus.publish({ kind: 'simulate', matchId: DEMO, outcomes });
    return reply.status(202).send({ accepted: count });
  });

  fastify.post<WithMatch>('/api/matches/:id/predictions', async (req, reply) => {
    const user = await auth.authenticate(req.headers.authorization);
    const m = find(req);
    return reply.status(201).send({ prediction: await predictions.create(m.state, user.id, parse(body.prediction, req.body)) });
  });
  fastify.get<WithMatch>('/api/matches/:id/predictions/me', async (req) => {
    const user = await auth.authenticate(req.headers.authorization);
    return predictions.mine(find(req).matchId, user.id);
  });
  fastify.get<WithMatch>('/api/matches/:id/leaderboard', async (req) => ({ leaderboard: await predictions.leaderboard(find(req).matchId) }));

  fastify.get<WithMatch>('/api/matches/:id/chat', async (req) => ({ messages: await chat.recent(find(req).matchId, 50) }));
  fastify.post<WithMatch>('/api/matches/:id/chat', async (req, reply) => {
    const user = await auth.authenticate(req.headers.authorization);
    const m = find(req);
    return reply.status(201).send({ message: await chat.post(m.matchId, user, parse(body.chat, req.body).text) });
  });
  fastify.post<WithMatch>('/api/matches/:id/ask', async (req) => {
    const user = await auth.authenticate(req.headers.authorization);
    const m = find(req);
    const { question } = parse(body.ask, req.body);
    await limit(`ask:${user.id}`, 20, 60_000, 'That is a lot of questions. Try again in a minute.');
    return ask.answer(question, m.state, m.lastBall);
  });

  fastify.get('/api/push/key', async () => ({ publicKey: push.publicKey }));
  fastify.post<WithMatch>('/api/matches/:id/push', async (req, reply) => {
    const user = await auth.authenticate(req.headers.authorization);
    await push.subscribe(find(req).matchId, user.id, parse(body.push, req.body));
    return reply.status(201).send({ subscribed: true });
  });
  fastify.delete<WithMatch>('/api/matches/:id/push', async (req) => {
    const user = await auth.authenticate(req.headers.authorization);
    await push.unsubscribe(user.id, parse(body.unpush, req.body).endpoint);
    return { subscribed: false };
  });

  const webDir = resolve(config.webDir);
  const hasWeb = existsSync(resolve(webDir, 'index.html'));
  if (hasWeb) {
    await fastify.register(fastifyStatic, {
      root: webDir, cacheControl: false,
      setHeaders: (res, path) => { res.setHeader('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'); },
    });
  }
  fastify.setNotFoundHandler((req, reply) => {
    if (hasWeb && req.method === 'GET' && !req.url.startsWith('/api/') && req.headers.accept?.includes('text/html')) return reply.sendFile('index.html');
    return reply.status(404).send({ error: 'Not found.', code: 'not_found' });
  });
  hub.attach(fastify.server);

  let closed = false;
  return {
    fastify, simulator, match, hub,
    async listen() {
      if (config.simulatorEnabled) simulator.start();
      await fastify.listen({ port: config.port, host: config.host });
      const address = fastify.server.address();
      return typeof address === 'object' && address ? address.port : config.port;
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(bankTimer);
      await simulator.stop(); // Give up the lock first, so another instance starts bowling at once.
      await hub.close();
      await fastify.close();
      await bus.close();
      await db.close();
    },
  };
}
