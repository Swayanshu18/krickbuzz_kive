import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from '../../src/shared/types.ts';
import { api, ApiError, setSession } from './api.ts';
import { Notice } from './ui.tsx';

export function AuthDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const isNew = mode === 'signup';

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError('');
    try {
      setSession(await api<{ token: string; user: User }>(`/auth/${mode}`, { body: form }));
      onDone();
    } catch (err) { setError((err as ApiError).message); setBusy(false); }
  };

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="auth-title" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form onSubmit={submit}>
        <h2 id="auth-title">{isNew ? 'Join the match' : 'Welcome back'}</h2>
        <p>{isNew ? 'You need an account to predict, chat and ask questions.' : 'Log in to pick up your points.'}</p>
        {isNew && <label>Name<input name="name" required maxLength={40} autoComplete="nickname" autoFocus /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" autoFocus={!isNew} /></label>
        <label>Password<input name="password" type="password" required minLength={isNew ? 8 : 1} autoComplete={isNew ? 'new-password' : 'current-password'} />{isNew && <small>At least 8 characters</small>}</label>
        {error && <Notice tone="error">{error}</Notice>}
        <button type="submit" className="button wide" disabled={busy}>{busy ? 'One moment' : isNew ? 'Sign up' : 'Log in'}</button>
        <div className="dialog-foot">
          <button type="button" className="link" onClick={() => { setMode(isNew ? 'login' : 'signup'); setError(''); }}>{isNew ? 'I have an account' : 'Create an account'}</button>
          <button type="button" className="link" onClick={onClose}>Not now</button>
        </div>
      </form>
    </dialog>
  );
}
