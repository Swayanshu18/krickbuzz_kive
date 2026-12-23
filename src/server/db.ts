import { mkdirSync } from 'node:fs';
import type { Config } from './config.ts';
import type { Log } from './log.ts';

export type Row = Record<string, any>;
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  kind: 'postgres' | 'embedded';
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Postgres when DATABASE_URL is set; otherwise PGlite, which is Postgres running inside this process. */
export async function openDb(config: Config, log: Log): Promise<Db> {
  const db = config.databaseUrl ? await openPostgres(config, log) : await openEmbedded(config);
  await migrate(db);
  return db;
}

async function openPostgres(config: Config, log: Log): Promise<Db> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString: config.databaseUrl!, max: config.databasePoolSize,
    connectionTimeoutMillis: 8000, idleTimeoutMillis: 30_000,
  });
  pool.on('error', (err) => log.warn({ err }, 'idle postgres connection failed'));
  // Set on each new connection rather than as a startup parameter: hosted connection poolers refuse startup parameters they do not know.
  pool.on('connect', (client) => { client.query('SET statement_timeout = 10000').catch((err) => log.warn({ err }, 'could not set the statement timeout')); });
  return {
    kind: 'postgres',
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: async (sql, params) => (await client.query(sql, params as any[])).rows as any });
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openEmbedded(config: Config): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (!config.embeddedDataDir.startsWith('memory:')) mkdirSync(config.embeddedDataDir, { recursive: true });
  const lite = await PGlite.create(config.embeddedDataDir);
  return {
    kind: 'embedded',
    query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any,
    tx: (fn) => lite.transaction((t) => fn({ query: async (sql, params) => (await t.query(sql, params as any[])).rows as any })) as any,
    close: () => lite.close(),
  };
}

export const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE,
    name text NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS matches (
    id text PRIMARY KEY,
    title text NOT NULL,
    overs int NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  // The primary key is what makes a duplicate or forked sequence impossible, whoever is writing.
  `CREATE TABLE IF NOT EXISTS balls (
    match_id text NOT NULL REFERENCES matches(id),
    seq int NOT NULL,
    cycle int NOT NULL,
    innings smallint NOT NULL,
    over_no smallint NOT NULL,
    ball_no smallint NOT NULL,
    legal boolean NOT NULL,
    batter text NOT NULL,
    non_striker text NOT NULL,
    bowler text NOT NULL,
    runs_bat smallint NOT NULL,
    extra_kind text,
    extra_runs smallint NOT NULL DEFAULT 0,
    runs smallint NOT NULL,
    wicket_kind text,
    player_out text,
    fielder text,
    free_hit boolean NOT NULL DEFAULT false,
    detail jsonb NOT NULL,
    score jsonb NOT NULL,
    commentary text,
    commentary_source text,
    ts bigint NOT NULL,
    PRIMARY KEY (match_id, seq)
  )`,
  `CREATE INDEX IF NOT EXISTS balls_by_over ON balls (match_id, cycle, innings, over_no)`,
  // The unique key is what makes a second prediction for the same over impossible.
  `CREATE TABLE IF NOT EXISTS predictions (
    id uuid PRIMARY KEY,
    match_id text NOT NULL REFERENCES matches(id),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cycle int NOT NULL,
    innings smallint NOT NULL,
    over_no smallint NOT NULL,
    bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
    points smallint,
    actual_runs smallint,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (match_id, user_id, cycle, innings, over_no)
  )`,
  `CREATE INDEX IF NOT EXISTS predictions_unscored ON predictions (match_id, cycle, innings, over_no) WHERE points IS NULL`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id uuid PRIMARY KEY,
    match_id text NOT NULL REFERENCES matches(id),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body text NOT NULL,
    status text NOT NULL CHECK (status IN ('ok', 'blocked')),
    reason text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS chat_recent ON chat_messages (match_id, created_at DESC) WHERE status = 'ok'`,
  `CREATE TABLE IF NOT EXISTS innings_summaries (
    match_id text NOT NULL REFERENCES matches(id),
    cycle int NOT NULL,
    innings smallint NOT NULL,
    data jsonb NOT NULL,
    PRIMARY KEY (match_id, cycle, innings)
  )`,
  // One small row for each finished game. It outlives the game's balls, so the points table survives.
  `CREATE TABLE IF NOT EXISTS match_results (
    match_id text NOT NULL REFERENCES matches(id),
    cycle int NOT NULL,
    data jsonb NOT NULL,
    PRIMARY KEY (match_id, cycle)
  )`,
  `CREATE TABLE IF NOT EXISTS commentary_bank (
    kind text NOT NULL,
    line text NOT NULL,
    PRIMARY KEY (kind, line)
  )`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint text PRIMARY KEY,
    user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    match_id text NOT NULL REFERENCES matches(id),
    keys jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL)`,
];

async function migrate(db: Db): Promise<void> {
  await db.tx(async (q) => {
    // Two instances may boot at once; the lock makes the second one wait.
    await q.query('SELECT pg_advisory_xact_lock(727001)');
    for (const statement of SCHEMA) await q.query(statement);
  });
}
