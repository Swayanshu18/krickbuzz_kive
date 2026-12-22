import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from './api.ts';
import { Notice } from './ui.tsx';

interface Item { id: number; question: string; answer?: string; grounded?: boolean; error?: string }
const IDEAS = ['Who is the top scorer?', 'Who has the best bowling figures?', 'What happened in the last over?', 'How many sixes so far?', 'Who got out last?', 'Kitne run chahiye?'];

const Recognition: any = (globalThis as any).SpeechRecognition ?? (globalThis as any).webkitSpeechRecognition;

export function Ask({ needLogin, items, setItems }: { needLogin: (then: () => void) => void; items: Item[]; setItems: (fn: (items: Item[]) => Item[]) => void }) {
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const recognition = useRef<any>(null);

  const ask = (question: string, spoken = false) => {
    const q = question.trim();
    if (!q) return;
    needLogin(async () => {
      const id = Date.now();
      setText('');
      setItems((list) => [{ id, question: q }, ...list].slice(0, 30));
      const finish = (patch: Partial<Item>) => setItems((list) => list.map((x) => (x.id === id ? { ...x, ...patch } : x)));
      try {
        const r = await api<{ answer: string; grounded: boolean }>('/matches/demo/ask', { body: { question: q } });
        finish(r);
        if (spoken && 'speechSynthesis' in window) { // Asked aloud, answered aloud.
          const u = new SpeechSynthesisUtterance(r.answer);
          u.lang = 'en-IN';
          speechSynthesis.cancel();
          speechSynthesis.speak(u);
        }
      } catch (e) { finish({ error: (e as ApiError).message }); }
    });
  };

  const listen = () => {
    if (listening) { recognition.current?.stop(); return; }
    const r = new Recognition();
    recognition.current = r;
    r.lang = 'en-IN';
    r.interimResults = true;
    let heard = '';
    r.onresult = (e: any) => { heard = [...e.results].map((x: any) => x[0].transcript).join(''); setText(heard); };
    r.onerror = (e: any) => setVoiceError(e.error === 'not-allowed' ? 'Allow the microphone in your browser to ask by voice.' : e.error === 'no-speech' ? 'Nothing was heard. Try again.' : 'Voice is not working right now. Type your question instead.');
    r.onend = () => { setListening(false); if (heard) ask(heard, true); };
    setVoiceError('');
    setListening(true);
    r.start();
  };

  return (
    <div className="ask">
      <form className="composer composer-top" onSubmit={(e: FormEvent) => { e.preventDefault(); ask(text); }}>
        <div className="composer-row">
          <label className="sr-only" htmlFor="ask-text">Your question</label>
          <input id="ask-text" value={text} maxLength={300} autoComplete="off" placeholder={listening ? 'Listening' : 'Ask about this match'} onChange={(e) => setText(e.target.value)} enterKeyHint="send" />
          {Recognition && (
            <button type="button" className={`button-icon${listening ? ' is-on' : ''}`} aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Ask by voice'} onClick={listen}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" /></svg>
            </button>
          )}
          <button type="submit" className="button" disabled={!text.trim()}>Ask</button>
        </div>
        {voiceError && <Notice tone="error">{voiceError}</Notice>}
      </form>
      <div className="chips" role="group" aria-label="Example questions">{IDEAS.map((q) => <button key={q} type="button" onClick={() => ask(q)}>{q}</button>)}</div>
      <div className="answers" role="log" aria-label="Answers">
        {!items.length && <Notice>Answers come only from the balls bowled in this match. If the data can't answer, you will be told so.</Notice>}
        {items.map((x) => (
          <article key={x.id} className="answer">
            <h2>{x.question}</h2>
            {x.error ? <Notice tone="error">{x.error}</Notice> : x.answer ? <p className={x.grounded ? '' : 'refused'}>{x.answer}</p> : <p className="pending">Checking the scorecard</p>}
          </article>
        ))}
      </div>
    </div>
  );
}
export type AskItem = Item;
