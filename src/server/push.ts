/** Web Push alerts for wickets. The VAPID key pair is made on first run and kept in the database. */
import webpush, { WebPushError } from 'web-push';
import { team } from '../shared/teams.ts';
import type { Ball } from '../shared/types.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { Log } from './log.ts';

/** The server calls the address a browser gives it, so only the real push services are accepted. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^([\w-]+\.)*push\.services\.mozilla\.com$/, /^([\w-]+\.)*notify\.windows\.com$/, /^([\w-]+\.)*push\.apple\.com$/];
export function isPushEndpoint(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.port && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch { return false; }
}

export interface Subscription { endpoint: string; keys: { p256dh: string; auth: string } }

export class Push {
  publicKey = '';
  constructor(private db: Db, private config: Config, private log: Log) {}

  async init(): Promise<void> {
    await this.db.query(`INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [JSON.stringify(webpush.generateVAPIDKeys())]);
    const [row] = await this.db.query(`SELECT value FROM settings WHERE key = 'vapid'`);
    this.publicKey = row!.value.publicKey;
    webpush.setVapidDetails(this.config.vapidSubject, row!.value.publicKey, row!.value.privateKey);
  }

  async subscribe(matchId: string, userId: string, s: Subscription): Promise<void> {
    await this.db.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, match_id, keys) VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, match_id = EXCLUDED.match_id, keys = EXCLUDED.keys`,
      [s.endpoint, userId, matchId, JSON.stringify(s.keys)]);
  }
  async unsubscribe(userId: string, endpoint: string): Promise<void> {
    await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [endpoint, userId]);
  }

  async wicket(b: Ball): Promise<void> {
    const rows = await this.db.query('SELECT endpoint, keys FROM push_subscriptions WHERE match_id = $1', [b.matchId]);
    if (!rows.length) return;
    const payload = JSON.stringify({
      title: `Wicket! ${b.wicket!.out} is out`,
      body: `${team(b.score.battingTeam).name} ${b.score.runs}/${b.score.wickets} in ${b.score.overs} overs`,
      tag: `wicket-${b.matchId}`, url: '/',
    });
    for (let i = 0; i < rows.length; i += 50) {
      await Promise.all(rows.slice(i, i + 50).map(async (r) => {
        try {
          await webpush.sendNotification({ endpoint: r.endpoint, keys: r.keys }, payload, { TTL: 60, urgency: 'high', timeout: 5000 });
        } catch (err) {
          const status = err instanceof WebPushError ? err.statusCode : 0;
          if (status === 404 || status === 410) await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [r.endpoint]);
          else this.log.warn({ status }, 'push not delivered');
        }
      }));
    }
  }
}
