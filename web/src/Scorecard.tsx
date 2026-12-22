import { useState } from 'react';
import { formatOvers, rate, strikeRate } from '../../src/shared/scoring.ts';
import { team } from '../../src/shared/teams.ts';
import type { InningsState, MatchState } from '../../src/shared/types.ts';
import { TeamPerformanceView } from './Teams.tsx';

export function Scorecard({ state, onResults }: { state: MatchState; onResults?: () => void }) {
  const [picked, setPicked] = useState<number | null>(null);
  const inn = state.innings.find((i) => i.number === picked) ?? state.innings.at(-1)!;
  return (
    <div className="card-view">
      <TeamPerformanceView state={state} />
      {state.innings.length > 1 && (
        <div className="chips" role="group" aria-label="Innings">
          {state.innings.map((i) => <button key={i.number} type="button" aria-pressed={i === inn} onClick={() => setPicked(i.number)}>{team(i.battingTeam).name}</button>)}
        </div>
      )}
      <Innings inn={inn} />
      {state.previousResult && onResults && <p className="previous">Last match: {state.previousResult}. <button type="button" className="link" onClick={onResults}>Results and table</button></p>}
    </div>
  );
}

function Innings({ inn }: { inn: InningsState }) {
  const e = inn.extras;
  const waiting = team(inn.battingTeam).players.filter((p) => !inn.batters.some((b) => b.name === p.name));
  return (
    <>
      <table>
        <caption>{team(inn.battingTeam).name}, {inn.runs}/{inn.wickets} in {formatOvers(inn.legalBalls)} overs</caption>
        <thead><tr><th scope="col">Batter</th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Balls">B</abbr></th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
        <tbody>
          {inn.batters.map((b) => (
            <tr key={b.name} className={b.out ? '' : 'is-in'}>
              <th scope="row">{b.name}<small>{b.dismissal ?? 'not out'}</small></th>
              <td className="strong">{b.runs}</td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{strikeRate(b.runs, b.balls).toFixed(1)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><th scope="row">Extras<small>wides {e.wides}, no-balls {e.noBalls}, byes {e.byes}, leg byes {e.legByes}</small></th><td className="strong">{e.wides + e.noBalls + e.byes + e.legByes}</td><td colSpan={4} /></tr></tfoot>
      </table>
      {waiting.length > 0 && !inn.closed && <p className="waiting"><b>Yet to bat</b> {waiting.map((p) => p.name).join(', ')}</p>}
      <table>
        <caption>{team(inn.bowlingTeam).name} bowling</caption>
        <thead><tr><th scope="col">Bowler</th><th scope="col"><abbr title="Overs">O</abbr></th><th scope="col"><abbr title="Maidens">M</abbr></th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Wickets">W</abbr></th><th scope="col"><abbr title="Runs per over">Econ</abbr></th></tr></thead>
        <tbody>
          {inn.bowlers.map((b) => (
            <tr key={b.name}><th scope="row">{b.name}</th><td>{formatOvers(b.legalBalls)}</td><td>{b.maidens}</td><td>{b.runs}</td><td className="strong">{b.wickets}</td><td>{rate(b.runs, b.legalBalls).toFixed(2)}</td></tr>
          ))}
        </tbody>
      </table>
      {inn.fallOfWickets.length > 0 && (
        <section className="falls"><h2>Fall of wickets</h2>
          <ol>{inn.fallOfWickets.map((f) => <li key={f.wicket}><b>{f.runs}/{f.wicket}</b> {f.player} <small>{f.overs} overs</small></li>)}</ol>
        </section>
      )}
    </>
  );
}
