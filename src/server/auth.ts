import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import { SignJWT, jwtVerify } from 'jose';
import type { Config } from './config.ts';
import type { Role, User } from '../shared/types.ts';
import { isUniqueViolation, type Db, type Row } from './db.ts';
import { HttpError } from './errors.ts';

const toUser = (r: Row): User => ({ id: r.id, email: r.email, name: r.name, role: r.role as Role });

/** Runs at most `max` jobs at once, so a burst of sign-ups cannot take the CPU from the live feed. */
export function limitConcurrency(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((r) => waiting.push(r)); else active++;
    try { return await job(); } finally {
      const next = waiting.shift();
      if (next) next(); else active--;
    }
  };
}

export class Auth {
  private secret: Uint8Array;
  private hashing = limitConcurrency(2);
  private dummyHash: Promise<string>;
  private cache = new Map<string, { user: User; expires: number }>();

  constructor(private db: Db, private config: Config) {
    this.secret = new TextEncoder().encode(config.jwtSecret);
    this.dummyHash = bcrypt.hash(randomUUID(), config.bcryptCost);
  }

  /** Everyone who signs up is a fan. Admins come only from ADMIN_EMAIL and ADMIN_PASSWORD. */
  async signup(input: { email: string; password: string; name: string }): Promise<{ token: string; user: User }> {
    const hash = await this.hashing(() => bcrypt.hash(input.password, this.config.bcryptCost));
    try {
      const rows = await this.db.query(
        `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, email, name, role`,
        [randomUUID(), input.email, input.name, hash],
      );
      const user = toUser(rows[0]!);
      return { token: await this.sign(user), user };
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'email_taken', 'That email already has an account. Log in instead.');
      throw err;
    }
  }

  async login(input: { email: string; password: string }): Promise<{ token: string; user: User }> {
    const [row] = await this.db.query('SELECT * FROM users WHERE email = $1', [input.email]);
    // Compare against a dummy hash for unknown emails, so timing does not reveal who has an account.
    const hash = row?.password_hash ?? (await this.dummyHash);
    const ok = await this.hashing(() => bcrypt.compare(input.password, hash));
    if (!row || !ok) throw new HttpError(401, 'bad_credentials', 'Email or password is incorrect.');
    const user = toUser(row);
    return { token: await this.sign(user), user };
  }

  private sign(user: User) {
    return new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(user.id).setIssuedAt().setExpirationTime('7d').sign(this.secret);
  }

  /** The token only says who you are. The role is read from the database, never from the token. */
  async authenticate(header: string | undefined, { fresh = false } = {}): Promise<User> {
    const token = /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1];
    if (!token) throw new HttpError(401, 'unauthenticated', 'Log in to do that.');
    let id: string;
    try {
      const { payload } = await jwtVerify(token, this.secret, { algorithms: ['HS256'] });
      id = payload.sub!;
    } catch {
      throw new HttpError(401, 'bad_token', 'Your session has ended. Log in again.');
    }
    const cached = this.cache.get(id);
    if (!fresh && cached && cached.expires > Date.now()) return cached.user;
    const [row] = await this.db.query('SELECT id, email, name, role FROM users WHERE id = $1', [id]);
    if (!row) throw new HttpError(401, 'bad_token', 'Your session has ended. Log in again.');
    const user = toUser(row);
    if (this.cache.size > 10_000) this.cache.clear();
    this.cache.set(id, { user, expires: Date.now() + 30_000 });
    return user;
  }

  async requireAdmin(header: string | undefined): Promise<User> {
    const user = await this.authenticate(header, { fresh: true });
    if (user.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only an admin can do that.');
    return user;
  }

  async seedAdmin(): Promise<void> {
    const { adminEmail, adminPassword, bcryptCost } = this.config;
    if (!adminEmail || !adminPassword) return;
    const hash = await bcrypt.hash(adminPassword, bcryptCost);
    await this.db.query(
      `INSERT INTO users (id, email, name, password_hash, role) VALUES ($1, $2, 'Match admin', $3, 'admin')
       ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash`,
      [randomUUID(), adminEmail, hash],
    );
  }
}
