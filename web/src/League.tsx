import { useEffect, useRef } from 'react';
import { formatOvers } from '../../src/shared/scoring.ts';
import { team } from '../../src/shared/teams.ts';
import type { GameResult, League, MatchState } from '../../src/shared/types.ts';
import { usePastGame } from './league.ts';
import { Scorecard } from './Scorecard.tsx';
import { Skeleton, time } from './ui.tsx';

type Result = League['results'][number];
const vs = (teams: [string, string]) => `${team(teams[0]).name} v ${team(teams[1]).name}`;

/** One finished game: both scores, who won and the player of the match. */
function ResultCard({ result, heading, level: Heading, onOpen }: { result: Result; heading: string; level: 'h2' | 'h3'; onOpen: (cycle: number) => void }) {
  return (
    <article className="result">
      <header><Heading>{heading}</Heading><p>{result.venue}, {time(result.endedAt)}</p></header>
      <ul>
        {result.innings.map((inn, i) => (
          <li key={inn.team} className={`glance-score${inn.team === result.winner ? ' is-winner' : ''}`}>
            <span className={`team-key team-key-${i + 1}`} aria-hidden="true" /><span>{team(inn.team).name}</span><b>{inn.runs}/{inn.wickets}</b><small>({formatOvers(inn.legalBalls)})</small>
          </li>
        ))}
      </ul>
      <p className="result-line">{result.result}</p>
      {result.playerOfMatch && <p className="result-star">Player of the match: <b>{result.playerOfMatch.name}</b>, {result.playerOfMatch.line}</p>}
      {result.scorecard && <button type="button" className="link" onClick={() => onOpen(result.cycle)}>Full scorecard<span className="sr-only">, match {result.matchNo}</span></button>}
    </article>
  );
}

/** Shown above the feed while a new game is young, so the game that just ended does not simply vanish. */
export function LastResult({ league, state, onOpen }: { league: League | null; state: MatchState; onOpen: (cycle: number) => void }) {
  const last = league?.results[0];
  const young = state.innings.length === 1 && state.innings[0]!.legalBalls < 18;
  if (!last || !young || last.cycle !== state.cycle - 1) return null;
  return <section className="last-result" aria-label="Last match"><ResultCard result={last} heading={`Last match: match ${last.matchNo}`} level="h2" onOpen={onOpen} /></section>;
}

/** Recent results and the points table, or the scorecard of one finished game. */
export function LeagueView({ league, open, setOpen }: { league: League | null; open: number | null; setOpen: (cycle: number | null) => void }) {
  if (open !== null) return <PastScorecard cycle={open} summary={league?.results.find((r) => r.cycle === open) ?? null} onBack={() => setOpen(null)} />;
  if (!league) return <Skeleton lines={6} />;
  const { current, next, results, table, lastSeason } = league;
  const ties = table.some((r) => r.tied > 0);
  return (
    <div className="league">
      <section className="fixture-now">
        <h2>Season {current.season}</h2>
        <p><b>On now:</b> match {current.matchNo} of {current.of}, {vs(current.teams)} in {current.venue}.</p>
        <p><b>Up next:</b> {next.season === current.season ? `match ${next.matchNo}` : `season ${next.season} starts`}, {vs(next.teams)} in {next.venue}.</p>
      </section>
      <section>
        <h2>Recent results</h2>
        {results.length === 0 ? <p className="notice">No match has finished yet. The first result will show here.</p> : (
          <ol className="results">
            {results.map((r) => <li key={r.cycle}><ResultCard result={r} heading={r.season === current.season ? `Match ${r.matchNo}` : `Season ${r.season}, match ${r.matchNo}`} level="h3" onOpen={setOpen} /></li>)}
          </ol>
        )}
      </section>
      <table className="standings">
        <caption>Points table, season {current.season}</caption>
        <thead><tr><th scope="col">Team</th><th scope="col"><abbr title="Played">P</abbr></th><th scope="col"><abbr title="Won">W</abbr></th><th scope="col"><abbr title="Lost">L</abbr></th>{ties && <th scope="col"><abbr title="Tied">T</abbr></th>}<th scope="col"><abbr title="Points">Pts</abbr></th><th scope="col"><abbr title="Net run rate">NRR</abbr></th></tr></thead>
        <tbody>
          {table.map((r) => (
            <tr key={r.code} className={current.teams.includes(r.code) ? 'is-in' : ''}>
              <th scope="row">{team(r.code).name}{current.teams.includes(r.code) && <span className="sr-only"> (playing now)</span>}</th>
              <td>{r.played}</td><td>{r.won}</td><td>{r.lost}</td>{ties && <td>{r.tied}</td>}<td className="strong">{r.points}</td><td>{r.nrr > 0 ? '+' : r.nrr < 0 ? '−' : ''}{Math.abs(r.nrr).toFixed(3)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="previous">2 points for a win, 1 for a tie. Teams level on points are split by net run rate. The teams playing now are marked.{lastSeason && ` Season ${lastSeason.season} was won by ${team(lastSeason.winner).name}.`}</p>
    </div>
  );
}

function PastScorecard({ cycle, summary, onBack }: { cycle: number; summary: GameResult | null; onBack: () => void }) {
  const { status, data, retry } = usePastGame(cycle);
  const game = data?.game ?? summary;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { scrollTo(0, 0); heading.current?.focus({ preventScroll: true }); }, [cycle]);
  return (
    <div className="league">
      <button type="button" className="link back" onClick={onBack}>Back to results</button>
      <header className="past-head">
        <h2 ref={heading} tabIndex={-1}>{game ? `Match ${game.matchNo}, season ${game.season}: ${vs(game.teams)}` : 'Finished match'}</h2>
        {game && <p className="result-line">{game.result}</p>}
        {game && <p>{game.venue}, {time(game.endedAt)}{game.playerOfMatch && <>. Player of the match: <b>{game.playerOfMatch.name}</b>, {game.playerOfMatch.line}</>}</p>}
      </header>
      {status === 'ready' && data ? <Scorecard key={cycle} state={data.state} />
        : status === 'loading' ? <Skeleton lines={6} />
          : status === 'gone' ? <p className="notice">The full scorecard of this match is not kept any more. Only the last few matches keep theirs.</p>
            : <div className="notice"><p>The scorecard could not be loaded.</p><button type="button" className="button" onClick={retry}>Try again</button></div>}
    </div>
  );
}
