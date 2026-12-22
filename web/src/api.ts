import { useSyncExternalStore } from 'react';
import type { User } from '../../src/shared/types.ts';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

interface Session { token: string; user: User }
const KEY = 'krikbuzz.session';
let session: Session | null = null;
try { session = JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { /* Storage is blocked: stay signed out. */ }
const listeners = new Set<() => void>();

export function setSession(next: Session | null) {
  session = next;
  try { if (next) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY); } catch { /* as above */ }
  for (const fn of listeners) fn();
}
export const useSession = () => useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => session);
export const isSignedIn = () => session !== null;

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(session ? { authorization: `Bearer ${session.token}` } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(0, 'offline', navigator.onLine ? 'The server did not answer. Try again.' : 'You are offline. Try again when you have a connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data as T;
  if (res.status === 401 && data.code === 'bad_token') setSession(null);
  throw new ApiError(res.status, data.code ?? 'error', data.error ?? 'Something went wrong. Try again.');
}
