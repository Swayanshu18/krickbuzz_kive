import { randomBytes } from 'node:crypto';

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const production = env.NODE_ENV === 'production';
  const num = (key: string, fallback: number, min = 0) => {
    const raw = env[key];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min) throw new Error(`${key} must be a number of at least ${min}, got "${raw}"`);
    return n;
  };
  if (production && (env.JWT_SECRET ?? '').length < 32) {
    throw new Error('JWT_SECRET must be set to at least 32 characters in production.');
  }
  return {
    production,
    port: num('PORT', 4000),
    host: env.HOST ?? '0.0.0.0',
    logLevel: env.LOG_LEVEL ?? 'info',
    databaseUrl: env.DATABASE_URL || null,
    databasePoolSize: num('DATABASE_POOL_SIZE', 8, 1),
    /** Where the embedded database keeps its files when DATABASE_URL is not set. "memory://" keeps nothing. */
    embeddedDataDir: env.EMBEDDED_DATA_DIR ?? '.data/pg',
    redisUrl: env.REDIS_URL || null,
    /** A random secret is fine in development; sign-ins end when the server restarts. */
    jwtSecret: env.JWT_SECRET || randomBytes(32).toString('hex'),
    adminEmail: env.ADMIN_EMAIL?.trim().toLowerCase() || null,
    adminPassword: env.ADMIN_PASSWORD || null,
    corsOrigins: env.CORS_ORIGINS ? env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) : null,
    trustProxyHops: num('TRUST_PROXY_HOPS', production ? 1 : 0),
    webDir: env.WEB_DIR ?? 'dist/web',
    /** 2.5 s, not 3: the contract is a ball at least every 3 s, and this leaves room for a slow write. */
    ballIntervalMs: num('BALL_INTERVAL_MS', 2500, 50),
    oversPerInnings: num('OVERS_PER_INNINGS', 20, 1),
    /** Finished games kept for replay. Older balls are deleted so free database tiers do not fill up. */
    keepCycles: num('KEEP_CYCLES', 6, 1),
    simulatorSeed: env.SIMULATOR_SEED ?? 'krikbuzz',
    simulatorEnabled: env.SIMULATOR !== 'off',
    maxSockets: num('MAX_SOCKETS', 5000, 1),
    bcryptCost: num('BCRYPT_COST', 10, 4),
    signupsPerMinutePerIp: num('SIGNUPS_PER_MINUTE_PER_IP', 120, 1),
    vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
    llm: {
      requestsPerMinute: num('LLM_REQUESTS_PER_MINUTE', 10, 1),
      requestsPerDay: num('LLM_REQUESTS_PER_DAY', 1000, 1),
      /** Writes commentary when its key is set, so that it does not use up the quota for fans' questions and chat. */
      commentaryProvider: env.LLM_COMMENTARY_PROVIDER || 'gemini',
      providers: [
        env.GROQ_API_KEY && {
          name: 'groq', key: env.GROQ_API_KEY,
          baseUrl: env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1',
          models: { fast: env.GROQ_FAST_MODEL ?? 'openai/gpt-oss-20b', smart: env.GROQ_SMART_MODEL ?? 'openai/gpt-oss-120b' },
        },
        env.GEMINI_API_KEY && {
          name: 'gemini', key: env.GEMINI_API_KEY,
          baseUrl: env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai',
          models: { fast: env.GEMINI_FAST_MODEL ?? 'gemini-3.5-flash-lite', smart: env.GEMINI_SMART_MODEL ?? 'gemini-3.5-flash-lite' },
        },
        env.OPENROUTER_API_KEY && env.OPENROUTER_MODEL && {
          name: 'openrouter', key: env.OPENROUTER_API_KEY,
          baseUrl: env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
          models: { fast: env.OPENROUTER_MODEL, smart: env.OPENROUTER_MODEL },
        },
      ].filter((x) => !!x),
    },
  };
}
