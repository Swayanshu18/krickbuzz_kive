import { createApp } from './app.ts';
import { loadConfig } from './config.ts';

try { process.loadEnvFile('.env'); } catch { /* No .env file: use the environment as it is. */ }

const config = loadConfig();
const app = await createApp(config);
const { log } = app.fastify;
if (!config.databaseUrl) log.warn(`DATABASE_URL is not set: using the embedded database in ${config.embeddedDataDir}`);
if (!config.llm.providers.length) log.warn('No AI key is set: commentary, summaries and moderation use built-in rules');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    log.info({ signal }, 'shutting down');
    setTimeout(() => process.exit(1), 10_000).unref();
    void app.close().then(() => process.exit(0), () => process.exit(1));
  });
}
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'));

await app.listen();
