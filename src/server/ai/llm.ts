/**
 * A small client for OpenAI-compatible chat APIs (Groq, Gemini, OpenRouter) with failover.
 * It returns null instead of throwing: every caller has an answer that does not need a model.
 */
import type { Config } from '../config.ts';
import type { Log } from '../log.ts';

export interface LlmRequest {
  tier: 'fast' | 'smart';
  /** Background work may use only part of the quota, so a fan's question is never starved by commentary. */
  purpose: 'interactive' | 'background';
  system: string;
  /** Sent as JSON, so text written by users stays data and is not mixed into the instructions. */
  input: unknown;
  maxTokens: number;
  timeoutMs: number;
}
type ProviderConfig = Config['llm']['providers'][number];
/** Providers count requests per model, so each model has its own quota here too. */
interface Quota {
  coolUntil: number;
  minute: number[];
  day: string;
  dayCount: number;
  /** What the provider last said about its daily limit. This survives restarts, unlike our own count. */
  reported: { limit: number; remaining: number; at: number } | null;
}

const BACKGROUND_SHARE = 0.5;
/** The commentary provider is only a backup for fans' requests, so it keeps less in reserve. */
const COMMENTARY_PROVIDER_SHARE = 0.8;
/** Below this many requests a day, a model cannot write a line for every ball. */
const PLENTY_PER_DAY = 5000;

export class Llm {
  private quotas = new Map<string, Quota>();
  constructor(private config: Omit<Config['llm'], 'commentaryProvider'> & { commentaryProvider?: string }, private log: Log, private fetcher: typeof fetch = fetch) {}
  get enabled() { return this.config.providers.length > 0; }

  private quota(p: ProviderConfig, tier: LlmRequest['tier']): Quota {
    const key = `${p.name}:${p.models[tier]}`;
    let q = this.quotas.get(key);
    if (!q) this.quotas.set(key, (q = { coolUntil: 0, minute: [], day: '', dayCount: 0, reported: null }));
    return q;
  }

  /** True when the daily limit is too small for a call on every ball. */
  get scarce(): boolean {
    return !this.config.providers.some((p) => (this.quota(p, 'fast').reported?.limit ?? this.config.requestsPerDay) >= PLENTY_PER_DAY);
  }

  /** Commentary goes to its own provider first; fans' requests go there last. */
  private order(purpose: LlmRequest['purpose']): ProviderConfig[] {
    const own = this.config.providers.filter((p) => p.name === this.config.commentaryProvider);
    const rest = this.config.providers.filter((p) => p.name !== this.config.commentaryProvider);
    return purpose === 'background' ? [...own, ...rest] : [...rest, ...own];
  }

  private reserve(p: ProviderConfig, q: Quota, purpose: LlmRequest['purpose']): boolean {
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    if (q.day !== today) { q.day = today; q.dayCount = 0; }
    q.minute = q.minute.filter((t) => t > now - 60_000);
    const share = purpose !== 'background' ? 1
      : p.name === this.config.commentaryProvider && this.config.providers.length > 1 ? COMMENTARY_PROVIDER_SHARE : BACKGROUND_SHARE;
    if (now < q.coolUntil || q.minute.length >= this.config.requestsPerMinute * share || q.dayCount >= this.config.requestsPerDay * share) return false;
    // Trust the provider's own count for an hour; after that some of the quota will have come back.
    if (q.reported && now - q.reported.at < 3_600_000 && q.reported.remaining <= q.reported.limit * (1 - share)) return false;
    q.minute.push(now);
    q.dayCount++;
    if (q.reported) q.reported.remaining--;
    return true;
  }

  /** The model's reply parsed as a JSON object, or null if no provider gave one in time. */
  async json(request: LlmRequest): Promise<Record<string, unknown> | null> {
    const deadline = Date.now() + request.timeoutMs;
    const order = this.order(request.purpose);
    for (const [i, p] of order.entries()) {
      const quota = this.quota(p, request.tier);
      const left = deadline - Date.now();
      if (left < 100) return null;
      if (!this.reserve(p, quota, request.purpose)) continue;
      try {
        const res = await this.fetcher(`${p.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${p.key}` },
          // A slow provider must leave time for the next one.
          signal: AbortSignal.timeout(i < order.length - 1 ? Math.round(left * 0.6) : left),
          body: JSON.stringify({
            model: p.models[request.tier],
            messages: [{ role: 'system', content: request.system }, { role: 'user', content: JSON.stringify(request.input) }],
            response_format: { type: 'json_object' },
            temperature: request.purpose === 'background' ? 0.8 : 0,
            max_tokens: request.maxTokens,
            ...(p.models[request.tier].includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
          }),
        });
        const limit = Number(res.headers.get('x-ratelimit-limit-requests'));
        const remaining = res.headers.get('x-ratelimit-remaining-requests');
        if (limit > 0 && remaining !== null) quota.reported = { limit, remaining: Number(remaining), at: Date.now() };
        if (!res.ok) {
          // Gemini names the limit in the body, not in headers.
          const body = await res.text().catch(() => '');
          const limits = [...body.matchAll(/"quotaId":\s*"([\w-]+)"/g)].map((m) => m[1]!);
          const retryAfter = Number(res.headers.get('retry-after')) || Number(/"retryDelay":\s*"([\d.]+)s"/.exec(body)?.[1]);
          const wait = limits.some((l) => /PerDay/i.test(l)) ? 3_600_000 : retryAfter > 0 ? retryAfter * 1000 : 60_000;
          quota.coolUntil = Date.now() + (res.status === 429 ? wait : 15_000);
          this.log.warn({ provider: p.name, status: res.status, limits, limit: /"quotaValue":\s*"(\d+)"/.exec(body)?.[1] }, 'llm request refused');
          continue;
        }
        const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        const parsed: unknown = JSON.parse(body.choices?.[0]?.message?.content ?? '');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      } catch (err) {
        this.log.warn({ provider: p.name, err: (err as Error).message }, 'llm request failed');
      }
    }
    return null;
  }
}
