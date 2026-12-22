import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, useSession } from './api.ts';
import type { Live } from './live.ts';
import { Notice, time } from './ui.tsx';

export function Chat({ live, needLogin }: { live: Live; needLogin: (then: () => void) => void }) {
  const session = useSession();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [unread, setUnread] = useState(false);
  const toEnd = () => { const el = log.current; if (el) el.scrollTop = el.scrollHeight; setUnread(false); };

  // Follow new messages, unless the fan has scrolled up to read.
  useLayoutEffect(() => { if (atEnd.current) toEnd(); else setUnread(true); }, [live.chat.length]);
  useEffect(() => { if (!error) return; const t = setTimeout(() => setError(''), 8000); return () => clearTimeout(t); }, [error]);

  const send = (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (!message || sending) return;
    needLogin(async () => {
      setSending(true);
      setError('');
      setText(''); // At once, so that anything typed while this is being checked is kept.
      try {
        await api('/matches/demo/chat', { body: { text: message } });
        atEnd.current = true;
      } catch (err) { setError((err as ApiError).message); setText((typed) => typed || message); } finally { setSending(false); }
    });
  };

  return (
    <div className="chat">
      <div className="chat-log" ref={log} role="log" aria-label="Fan chat" tabIndex={0}
        onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; if (atEnd.current) setUnread(false); }}>
        {!live.chat.length && <Notice>No messages yet. Say what you think of that last over.</Notice>}
        {live.chat.map((m, i) => {
          const follows = live.chat[i - 1]?.userId === m.userId && m.ts - live.chat[i - 1]!.ts < 120_000;
          return (
            <div key={m.id} className={`message${m.userId === session?.user.id ? ' is-mine' : ''}`}>
              {!follows && <p className="message-by"><b>{m.name}</b> <time dateTime={new Date(m.ts).toISOString()}>{time(m.ts)}</time></p>}
              <p className="message-text">{m.text}</p>
            </div>
          );
        })}
      </div>
      {unread && <button type="button" className="jump" onClick={() => { atEnd.current = true; toEnd(); }}>New messages</button>}
      <form className="composer" onSubmit={send}>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="composer-row">
          <label className="sr-only" htmlFor="chat-text">Message</label>
          <input id="chat-text" value={text} maxLength={280} autoComplete="off" placeholder="Message other fans" onChange={(e) => setText(e.target.value)} enterKeyHint="send" />
          <button type="submit" className="button" disabled={!text.trim() || sending}>Send</button>
        </div>
      </form>
    </div>
  );
}
