import { fixtureOf } from '../../src/shared/league.ts';
import { currentInnings, scoreOf } from '../../src/shared/scoring.ts';
import { team } from '../../src/shared/teams.ts';
import type { MatchState } from '../../src/shared/types.ts';
import { Mark } from './ui.tsx';

/** A number hung on the board one plate per digit. A plate flips when its digit changes. */
function Plates({ value, label, size = 'm' }: { value: string; label: string; size?: 'l' | 'm' }) {
  return (
    <div className={`plates plates-${size}`} aria-hidden="true">
      <div className="plates-row">
        {[...value].map((c, i) => c === '.' ? <span key={i} className="plate-point">.</span> : <span key={i} className="plate"><span key={c} className="plate-face">{c}</span></span>)}
      </div>
      <span className="plates-label">{label}</span>
    </div>
  );
}

const balls = (n: number) => `${n} ${n === 1 ? 'ball' : 'balls'}`;

export function Board({ state, compact }: { state: MatchState; compact: boolean }) {
  const inn = currentInnings(state);
  const s = scoreOf(state);
  const batting = team(inn.battingTeam);
  const fixture = fixtureOf(state);
  const final = fixture.stage === 'final';
  const first = state.innings.length > 1 ? state.innings[0]! : null;
  const over = inn.overs.at(-1);
  const bowler = inn.bowlers.find((b) => b.name === over?.bowler);
  const situation = state.result
    ?? (inn.closed ? `Innings over. ${team(inn.bowlingTeam).name} need ${inn.runs + 1} to win.`
      : s.runsNeeded !== null ? `Need ${s.runsNeeded} from ${balls(s.ballsLeft)}, at ${s.requiredRate!.toFixed(2)} an over`
        : `First innings, ${balls(s.ballsLeft)} left`);

  return (
    <section className={`board${compact ? ' board-compact' : ''}`} aria-label="Scoreboard">
      <p className="sr-only">Season {fixture.season}, {final ? 'the final' : `match ${fixture.matchNo} of ${fixture.of}`}, in {fixture.venue}. {batting.name} {s.runs} for {s.wickets} in {s.overs} overs. Run rate {s.runRate.toFixed(2)}. {situation}.</p>
      <div className="board-main">
        <div className="board-team">
          <p className="board-fixture" aria-hidden="true">Season {fixture.season} · {final ? 'Final' : `Match ${fixture.matchNo} of ${fixture.of}`} · {fixture.venue}</p>
          <h1>{batting.name}</h1>
          <p>{first ? `${team(first.battingTeam).name} made ${first.runs}/${first.wickets}` : `v ${team(inn.bowlingTeam).name}`}</p>
        </div>
        <div className="board-score">
          {/* Written 7/0, as on any scorecard. Without the slash, 7 for 0 reads as 70. */}
          <div className="board-total">
            <Plates value={String(s.runs)} label="Runs" size="l" />
            <span className="board-slash" aria-hidden="true">/</span>
            <Plates value={String(s.wickets)} label="Wickets" size="l" />
          </div>
          <Plates value={s.overs} label="Overs" />
          <div className="board-rate"><Plates value={s.runRate.toFixed(2)} label="Run rate" /></div>
        </div>
      </div>
      <p className={`board-situation${state.result ? ' is-result' : ''}`}>{situation}</p>
      {!compact && (
        <div className="board-detail">
          <ul className="board-batters" aria-label="Batting now">
            {[inn.striker, inn.nonStriker].filter((n) => n !== null).sort((a, b) => inn.batters.findIndex((x) => x.name === a) - inn.batters.findIndex((x) => x.name === b)).map((name) => {
              const b = inn.batters.find((x) => x.name === name)!;
              return <li key={name} className={name === inn.striker ? 'on-strike' : ''}><span>{name}{name === inn.striker && <span className="sr-only"> (on strike)</span>}</span><b>{b.runs}</b><small>({b.balls})</small></li>;
            })}
          </ul>
          {over && bowler && (
            <div className="board-over">
              <p><span>{bowler.name}</span><b>{bowler.wickets}/{bowler.runs}</b></p>
              <ol aria-label={`Over ${over.over}`}>{over.marks.map((m, i) => <li key={i}><Mark mark={m} small /></li>)}</ol>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
