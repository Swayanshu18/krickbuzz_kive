import { randomUUID } from 'node:crypto';
import type { ChatMessage, User } from '../shared/types.ts';
import { moderate } from './ai/moderation.ts';
import type { Llm } from './ai/llm.ts';
import type { Bus } from './bus.ts';
import type { Db } from './db.ts';
import { HttpError } from './errors.ts';

export const CHAT_LIMIT = 5;
export const CHAT_WINDOW_MS = 10_000;

export class Chat {
  constructor(private db: Db, private bus: Bus, private llm: Llm) {}

  /** The cheapest check runs first: rate limit, then moderation, then storage. */
  async post(matchId: string, user: User, text: string): Promise<ChatMessage> {
    const { allowed, retryAfterMs } = await this.bus.hit(`chat:${matchId}:${user.id}`, CHAT_LIMIT, CHAT_WINDOW_MS);
    if (!allowed) {
      const retryAfter = Math.ceil(retryAfterMs / 1000);
      throw new HttpError(429, 'rate_limited', `You can send ${CHAT_LIMIT} messages every 10 seconds. Try again in ${retryAfter} s.`, { retryAfter });
    }
    const message: ChatMessage = { id: randomUUID(), userId: user.id, name: user.name, text, ts: Date.now() };
    const verdict = await moderate(this.llm, text);
    await this.db.query(
      'INSERT INTO chat_messages (id, match_id, user_id, body, status, reason, created_at) VALUES ($1, $2, $3, $4, $5, $6, to_timestamp($7::double precision / 1000))',
      [message.id, matchId, user.id, text, verdict.allow ? 'ok' : 'blocked', verdict.allow ? null : verdict.reason, message.ts],
    );
    if (!verdict.allow) throw new HttpError(422, 'blocked', 'That message was not sent because it looks abusive. Keep it about the cricket.', { reason: verdict.reason });
    this.bus.publish({ kind: 'event', matchId, event: { type: 'chat', message } });
    return message;
  }

  async recent(matchId: string, limit: number): Promise<ChatMessage[]> {
    const rows = await this.db.query(
      `SELECT c.id, c.user_id, u.name, c.body, c.created_at FROM chat_messages c JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1 AND c.status = 'ok' ORDER BY c.created_at DESC LIMIT $2`, [matchId, limit]);
    return rows.reverse().map((r) => ({ id: r.id, userId: r.user_id, name: r.name, text: r.body, ts: new Date(r.created_at).getTime() }));
  }
}
