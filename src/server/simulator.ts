/**
 * Bowls the demo match for ever. Only the instance holding the leader lock bowls.
 * If two ever try at once (a Redis outage, an overlapping deploy) the balls primary key lets
 * one insert through; the loser reloads from the database, so fans still see a single sequence.
 */
import { fixtureFor } from '../shared/teams.ts';
import type { Ball, MatchState } from '../shared/types.ts';
import type { Bus } from './bus.ts';
import { isUniqueViolation, type Db } from './db.ts';
import type { Log } from './log.ts';
import { insertBall, type MatchRuntime } from './match-runtime.ts';
import { createBall, type ForcedOutcome } from './simulator-engine.ts';

export interface BowledBall { ball: Ball; before: MatchState; after: MatchState }

export class Simulator {
  leading = false;
  private timer: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private nextAt = 0;
  private lockTtl: number;

  constructor(private deps: {
    db: Db; bus: Bus; match: MatchRuntime; log: Log; intervalMs: number; seed: string;
    onBowled: (b: BowledBall) => void;
    onLead: () => Promise<void>;
    /** The two sides of the final that follows this finished league stage. */
    finalists: (lastLeagueGame: MatchState) => Promise<[string, string]>;
  }) {
    this.lockTtl = Math.max(6000, deps.intervalMs * 3);
  }

  private get lockName() { return `simulator:${this.deps.match.matchId}`; }

  start(): void { this.schedule(0); }

  private schedule(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.serial(() => this.tick()), Math.max(0, delay));
  }
  /** Scheduled balls and admin-requested balls never overlap. */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => {});
    return run;
  }

  private async tick(): Promise<void> {
    const { bus, match, intervalMs, log } = this.deps;
    let wait = 1000;
    try {
      let lead = await bus.lead(this.lockName, this.lockTtl);
      if (!lead && Date.now() - match.lastBallAt > intervalMs * 2) {
        // Quiet for too long. Either a message was lost or nobody is bowling.
        await match.sync();
        lead = Date.now() - match.lastBallAt > Math.max(10_000, intervalMs * 4);
      }
      if (lead && !this.leading) {
        await match.sync();
        log.info({ seq: match.latestSeq }, 'this instance is now bowling');
        this.nextAt = Math.max(Date.now(), match.lastBallAt + intervalMs);
        void this.deps.onLead().catch((err) => log.error({ err }, 'recovery after taking over failed'));
      }
      this.leading = lead;
      if (lead) {
        const now = Date.now();
        if (now >= this.nextAt) {
          await this.bowl();
          // Keep to a fixed grid so write time does not stretch the gap; after a stall, do not burst.
          this.nextAt = Math.max(this.nextAt + intervalMs, now + intervalMs * 0.8);
        }
        wait = this.nextAt - Date.now();
      }
    } catch (err) {
      log.error({ err }, 'could not bowl; trying again');
      wait = 500;
    }
    this.schedule(wait);
  }

  private async bowl(forced?: ForcedOutcome): Promise<Ball | null> {
    const { db, bus, match, seed, log } = this.deps;
    const before = match.state;
    // The next ball opens a final: its sides are the top two of the table as it stands now.
    const opensFinal = before.result !== null && fixtureFor(before.cycle + 1) === null;
    const { ball, state: after } = createBall(before, seed, Date.now(), forced, opensFinal ? await this.deps.finalists(before) : undefined);
    try {
      await insertBall(db, ball); // Stored first: any ball a fan sees can also be replayed.
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      log.warn({ seq: ball.seq }, 'another instance bowled this ball; reloading');
      this.leading = false;
      await match.sync();
      return null;
    }
    bus.publish({ kind: 'ball', matchId: match.matchId, ball });
    this.deps.onBowled({ ball, before, after });
    return ball;
  }

  /** Bowl extra balls now, for an admin. Only valid on the leading instance. */
  inject(outcomes: (ForcedOutcome | null)[]): Promise<Ball[]> {
    return this.serial(async () => {
      const balls: Ball[] = [];
      for (const outcome of outcomes) {
        const ball = await this.bowl(outcome ?? undefined);
        if (ball) balls.push(ball);
      }
      return balls;
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.queue;
    if (this.leading) await this.deps.bus.resign(this.lockName);
  }
}
