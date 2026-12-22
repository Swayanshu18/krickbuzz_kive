import { useEffect, useRef, useState } from 'react';
import { currentInnings, nextOpenOver, pointsFor } from '../../src/shared/scoring.ts';
import { team } from '../../src/shared/teams.ts';
import { BUCKETS, type Bucket, type MatchState, type Prediction } from '../../src/shared/types.ts';
import { api, ApiError, useSession } from './api.ts';
import { live as match, type Live } from './live.ts';
import { Notice, Skeleton } from './ui.tsx';

const same = (p: { cycle: number; innings: number; over: number }, q: { cycle: number; innings: number; over: number }) => p.cycle === q.cycle && p.innings === q.innings && p.over === q.over;

/** Kept above the tabs, so a pick is remembered while the fan looks at something else. */
export function usePredictions(live: Live) {
  const session = useSession();
  const [mine, setMine] = useState<{ predictions: Prediction[]; points: number } | null>(null);
  const handled = useRef(0);
  const userId = session?.user.id;
  const innings = live.state ? `${live.state.cycle}-${live.state.innings.length}` : '';

  useEffect(() => {
    setMine(null);
  }, [userId]);
  useEffect(() => {
    if (!userId) return;
    let gone = false;
    const load = () => api<{ predictions: Prediction[]; points: number }>('/matches/demo/predictions/me').then((m) => { if (!gone) setMine(m); }).catch(() => {});
    void load();
    return () => { gone = true; };
  }, [userId, innings, live.connection === 'live']);

  // Every fan gets the over's result, so points are worked out here instead of asking the server again.
  useEffect(() => {
    const fresh = live.overResults.slice(handled.current ? live.overResults.findIndex((r) => r.over * 1 + r.innings * 100 + r.cycle * 1000 === handled.current) + 1 : 0);
    const last = live.overResults.at(-1);
    if (!last || !fresh.length) return;
    handled.current = last.over + last.innings * 100 + last.cycle * 1000;
    setMine((m) => {
      if (!m) return m;
      let { points } = m;
      const predictions = m.predictions.map((p) => {
        const r = p.points === null ? fresh.find((x) => same(x, p)) : undefined;
        if (!r) return p;
        const won = pointsFor(p.bucket, r.runs);
        points += won;
        return { ...p, points: won, actualRuns: r.runs };
      });
      return { predictions, points };
    });
  }, [live.overResults]);

  const add = (p: Prediction) => setMine((m) => ({ points: m?.points ?? 0, predictions: [p, ...(m?.predictions ?? []).filter((x) => x.id !== p.id)] }));
  return { mine, add };
}

export function Predict({ state, live, mine, onPredicted, needLogin }: {
  state: MatchState; live: Live; mine: ReturnType<typeof usePredictions>['mine']; onPredicted: (p: Prediction) => void; needLogin: (then: () => void) => void;
}) {
  const session = useSession();
  const next = nextOpenOver(state);
  const inn = currentInnings(state);
  const over = inn.overs.at(-1);
  const ballsToGo = over && !over.complete && !inn.closed ? 6 - (inn.legalBalls % 6) : 0;
  const picked = mine?.predictions.find((p) => same(p, next));
  const side = next.innings === inn.number && next.cycle === state.cycle ? inn.battingTeam : null;
  const [sending, setSending] = useState<Bucket | null>(null);
  const [error, setError] = useState('');
  const overKey = `${next.cycle}-${next.innings}-${next.over}`;
  useEffect(() => setError(''), [overKey]);

  const choose = (bucket: Bucket) => needLogin(async () => {
    setSending(bucket);
    setError('');
    try {
      onPredicted((await api<{ prediction: Prediction }>('/matches/demo/predictions', { body: { innings: next.innings, over: next.over, bucket } })).prediction);
      match.refreshBoard();
    } catch (e) { setError((e as ApiError).message); } finally { setSending(null); }
  });
  const history = mine?.predictions.filter((p) => !same(p, next)).slice(0, 6) ?? [];

  return (
    <div className="predict">
      <section className="ticket">
        <h2>How many runs in over {next.over}?</h2>
        <p>{side ? `${team(side).name} batting. ` : ''}{ballsToGo ? `Locks in ${ballsToGo} ${ballsToGo === 1 ? 'ball' : 'balls'}.` : 'Locks on the next ball.'}</p>
        <div className="buckets" role="group" aria-label={`Runs in over ${next.over}`}>
          {BUCKETS.map((b) => (
            <button key={b} type="button" aria-pressed={picked?.bucket === b} disabled={!!picked || !!sending || live.connection !== 'live'} aria-busy={sending === b} onClick={() => choose(b)}>
              <b>{b.replace('-', '–')}</b><span>{picked?.bucket === b ? 'Your pick' : 'runs'}</span>
            </button>
          ))}
        </div>
        {error ? <Notice tone="error">{error}</Notice> : <p className="rules">{live.connection !== 'live' ? 'Predictions open again when you are back online.' : '10 points for the right range, 3 for the one next to it.'}</p>}
      </section>

      {session && (
        <section>
          <h2>Your predictions {mine && <span className="total">{mine.points} points</span>}</h2>
          {!mine ? <Skeleton lines={3} /> : !history.length ? <Notice>{picked ? 'Your result shows here when the over ends.' : 'Pick a range above to make your first prediction.'}</Notice> : (
            <ul className="history">
              {history.map((p) => (
                <li key={p.id}>
                  <span>Over {p.over}, {p.innings === 1 ? 'first' : 'second'} innings</span>
                  <span>{p.bucket.replace('-', '–')}{p.actualRuns !== null && <small>, {p.actualRuns} scored</small>}</span>
                  <b className={p.points ? 'won' : ''}>{p.points === null ? 'Waiting' : p.actualRuns === null ? 'Not bowled' : `+${p.points}`}</b>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section>
        <h2>Leaderboard</h2>
        {!live.leaderboard ? <Skeleton /> : !live.leaderboard.length ? <Notice>Nobody has predicted yet. Be the first on the board.</Notice> : (
          <table className="leaders">
            <thead><tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col">Right</th><th scope="col">Points</th></tr></thead>
            <tbody>{live.leaderboard.slice(0, 20).map((r) => (
              <tr key={r.userId} className={r.userId === session?.user.id ? 'is-you' : ''}><td>{r.rank}</td><th scope="row">{r.name}{r.userId === session?.user.id && <small> you</small>}</th><td>{r.exact} of {r.predictions}</td><td className="strong">{r.points}</td></tr>
            ))}</tbody>
          </table>
        )}
      </section>
    </div>
  );
}
