import { useMemo, useState } from 'react';
import { team } from '../../src/shared/teams.ts';
import type { Ball } from '../../src/shared/types.ts';
import { api, ApiError } from './api.ts';
import type { Live } from './live.ts';
import { Mark, markForBall, Notice, outcomeText, surname } from './ui.tsx';

const FILTERS = { all: 'Every ball', wickets: 'Wickets', boundaries: 'Fours and sixes' } as const;
type Filter = keyof typeof FILTERS;
const matches = (b: Ball, f: Filter) => f === 'all' || (f === 'wickets' ? b.wicket !== null : b.runsBat >= 4);

export function Feed({ live, admin }: { live: Live; admin: boolean }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [overs, setOvers] = useState(6);
  const groups = useMemo(() => {
    const out: { key: string; balls: Ball[] }[] = [];
    for (const b of live.balls) {
      const key = `${b.cycle}-${b.innings}-${b.over}`;
      if (out.at(-1)?.key !== key) out.push({ key, balls: [] });
      out.at(-1)!.balls.push(b);
    }
    return out.reverse();
  }, [live.balls]);
  const shown = groups.map((g) => ({ ...g, visible: g.balls.filter((b) => matches(b, filter)).reverse() })).filter((g) => g.visible.length);

  return (
    <div className="feed">
      {admin && <AdminBalls />}
      <div className="chips" role="group" aria-label="Show">
        {(Object.keys(FILTERS) as Filter[]).map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{FILTERS[f]}</button>)}
      </div>
      {!shown.length && <Notice>{filter === 'all' ? 'The first ball is on its way.' : `No ${filter === 'wickets' ? 'wickets' : 'fours or sixes'} yet in this game.`}</Notice>}
      {shown.slice(0, overs).map((g) => {
        const last = g.balls.at(-1)!;
        const runs = g.balls.reduce((t, b) => t + b.runs, 0);
        const summary = live.summaries.find((s) => s.cycle === last.cycle && s.innings === last.innings && s.seq === last.seq);
        return (
          <section key={g.key} className="over">
            {summary && (
              <article className="summary">
                <h2>{summary.headline}</h2>
                <p>{summary.summary}</p>
                <ul>{summary.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
              </article>
            )}
            <header>
              <h2>Over {last.over}</h2>
              <span>{runs} {runs === 1 ? 'run' : 'runs'}</span>
              <span className="over-score">{team(last.score.battingTeam).code} {last.score.runs}/{last.score.wickets}</span>
            </header>
            <ol>
              {g.visible.map((b) => (
                <li key={b.seq} className="ball">
                  <Mark mark={markForBall(b)} />
                  <div>
                    <p className="ball-line"><span className="ball-no">{b.over - 1}.{b.ball}</span> {surname(b.bowler)} to {surname(b.batter)}, <b>{outcomeText(b)}</b></p>
                    {b.commentary && <p className="ball-text">{b.commentary}</p>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
      {shown.length > overs && <button type="button" className="button-quiet wide" onClick={() => setOvers(overs + 8)}>Show earlier overs</button>}
    </div>
  );
}

function AdminBalls() {
  const [message, setMessage] = useState('');
  const send = async (outcome: string) => {
    try { await api('/matches/demo/simulate', { body: { outcome } }); setMessage(`Bowled: ${outcome}`); } catch (e) { setMessage((e as ApiError).message); }
  };
  return (
    <section className="admin" aria-label="Admin">
      <h2>Bowl a ball now</h2>
      <div className="chips">{['wicket', 'six', 'four', 'wide', 'dot'].map((o) => <button key={o} type="button" onClick={() => void send(o)}>{o[0]!.toUpperCase() + o.slice(1)}</button>)}</div>
      <p role="status">{message}</p>
    </section>
  );
}
