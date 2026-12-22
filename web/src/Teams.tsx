import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { performanceOf, runsByOver, sameStage, type TeamPerformance } from '../../src/shared/performance.ts';
import { formatOvers } from '../../src/shared/scoring.ts';
import { team } from '../../src/shared/teams.ts';
import type { MatchState } from '../../src/shared/types.ts';

/** The side that bats first is always team 1, so a team keeps its colour for the whole game. */
const Key = ({ side }: { side: number }) => <span className={`team-key team-key-${side + 1}`} aria-hidden="true" />;
const scoreText = (t: TeamPerformance) => (t.innings ? `${t.innings.runs}/${t.innings.wickets}` : '');
const both = (state: MatchState) => state.teams.map((code) => performanceOf(state, code));

/** Both teams at a glance, above the ball-by-ball feed. */
export function TeamsAtAGlance({ state, onOpen, onLeague }: { state: MatchState; onOpen: () => void; onLeague: () => void }) {
  return (
    <section className="glance" aria-label="Both teams">
      <ul>
        {both(state).map((t, i) => (
          <li key={t.code}>
            <p className="glance-score"><Key side={i} /><span>{team(t.code).name}</span>{t.innings ? <><b>{scoreText(t)}</b><small>({t.overs})</small></> : <small>Yet to bat</small>}</p>
            {(t.topBatter || t.topBowler) && (
              <p className="glance-best">
                {t.topBatter && <span>{t.topBatter.name} <b>{t.topBatter.runs}{t.topBatter.out ? '' : '*'}</b> ({t.topBatter.balls})</span>}
                {t.topBowler && <span>{t.topBowler.name} <b>{t.topBowler.wickets}/{t.topBowler.runs}</b> ({formatOvers(t.topBowler.legalBalls)})</span>}
              </p>
            )}
          </li>
        ))}
      </ul>
      <p className="glance-links"><button type="button" className="link" onClick={onOpen}>Full scorecard</button><button type="button" className="link" onClick={onLeague}>Results and table</button></p>
    </section>
  );
}

export function TeamPerformanceView({ state }: { state: MatchState }) {
  const teams = both(state);
  const stage = sameStage(state);
  const [a, b] = teams as [TeamPerformance, TeamPerformance];
  const rows: [string, (t: TeamPerformance) => string][] = [
    ['Score', scoreText],
    ['Overs', (t) => t.overs],
    ['Run rate', (t) => t.runRate.toFixed(2)],
    ['Fours', (t) => String(t.fours)],
    ['Sixes', (t) => String(t.sixes)],
    ['Dot balls', (t) => `${t.dots} (${t.dotPercent}%)`],
    ['Extras', (t) => String(t.extras)],
    ['Best stand', (t) => (t.bestStand ? `${t.bestStand.runs} (${t.bestStand.balls})` : '0')],
    ...a.phases.map(({ label }): [string, (t: TeamPerformance) => string] => [label, (t) => { const p = t.phases.find((x) => x.label === label); return p ? `${p.runs}/${p.wickets}` : '–'; }]),
  ];
  return (
    <section className="performance">
      <table className="versus">
        <caption>Team performance</caption>
        <thead><tr><td />{teams.map((t, i) => <th key={t.code} scope="col"><Key side={i} />{team(t.code).name}</th>)}</tr></thead>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}><th scope="row">{label}</th>{teams.map((t) => <td key={t.code} className={label === 'Score' ? 'strong' : ''}>{t.innings ? value(t) : label === 'Score' ? 'Yet to bat' : '–'}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {stage && (
        <p className="stage">After {stage.overs} {stage.overs === 1 ? 'over' : 'overs'}, {team(a.code).name} were {stage.first} and {team(b.code).name} {state.result ? 'were' : 'are'} {stage.second}: <b>{stage.lead === 0 ? 'level' : `${Math.abs(stage.lead)} ${stage.lead > 0 ? 'ahead' : 'behind'}`}</b>.</p>
      )}
      <Worm state={state} />
    </section>
  );
}

const HEIGHT = 220;
const PAD = { top: 12, right: 42, bottom: 26, left: 32 };

/** Runs through the innings, one line for each team. */
function Worm({ state }: { state: MatchState }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(240);
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    const watch = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry!.contentRect.width))));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);

  const overs = state.oversPerInnings;
  const lines = state.innings.map((inn) => {
    const totals = runsByOver(inn);
    return { code: inn.battingTeam, side: state.teams.indexOf(inn.battingTeam), totals, points: totals.map((runs, i) => ({ over: Math.min(i, inn.legalBalls / 6), runs })) };
  });
  const top = Math.max(50, ...lines.map((l) => l.totals.at(-1)!));
  const step = top > 200 ? 100 : 50;
  const max = Math.ceil(top / step) * step;
  const x = (over: number) => PAD.left + (over / overs) * (width - PAD.left - PAD.right);
  const y = (runs: number) => HEIGHT - PAD.bottom - (runs / max) * (HEIGHT - PAD.top - PAD.bottom);
  const ends = lines.map((l) => ({ ...l, at: l.points.at(-1)! }));
  const clash = ends.length > 1 && Math.abs(y(ends[0]!.at.runs) - y(ends[1]!.at.runs)) < 16 && Math.abs(x(ends[0]!.at.over) - x(ends[1]!.at.over)) < 40;
  const last = Math.max(...lines.map((l) => l.totals.length - 1));
  const shown = picked === null ? null : Math.min(picked, last);

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const left = e.currentTarget.getBoundingClientRect().left;
    setPicked(Math.max(0, Math.min(last, Math.round(((e.clientX - left - PAD.left) / (width - PAD.left - PAD.right)) * overs))));
  };
  return (
    <figure className="worm">
      <figcaption>
        <h2>Runs by over</h2>
        <p className="worm-read">
          <span>{shown === null ? 'Now' : shown === 0 ? 'Start' : `Over ${shown}`}</span>
          {lines.map((l) => <span key={l.code}><Key side={l.side} />{l.code} <b>{shown === null ? l.totals.at(-1) : l.totals[shown] ?? '–'}</b></span>)}
        </p>
      </figcaption>
      <div ref={box}>
        <svg width={width} height={HEIGHT} role="img" aria-label={`Runs by over. ${lines.map((l) => `${team(l.code).name} ${l.totals.at(-1)}`).join(', ')}. The numbers are in the table below.`}
          onPointerMove={move} onPointerDown={move} onPointerLeave={() => setPicked(null)}>
          {Array.from({ length: max / step + 1 }, (_, i) => i * step).map((r) => <g key={r}><line className="worm-grid" x1={PAD.left} x2={width - PAD.right} y1={y(r)} y2={y(r)} /><text x={PAD.left - 6} y={y(r) + 4} textAnchor="end">{r}</text></g>)}
          {[...new Set([0, 1, 2, 3, 4].map((i) => Math.round((overs * i) / 4)))].map((o) => <text key={o} x={x(o)} y={HEIGHT - 6} textAnchor="middle">{o}</text>)}
          {shown !== null && <line className="worm-cross" x1={x(shown)} x2={x(shown)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />}
          {lines.map((l) => <polyline key={l.code} className={`worm-line worm-line-${l.side + 1}`} points={l.points.map((p) => `${x(p.over)},${y(p.runs)}`).join(' ')} />)}
          {ends.map((l, i) => {
            const p = shown === null ? l.at : l.points[shown];
            return <g key={l.code}>{p && <circle className={`worm-dot worm-dot-${l.side + 1}`} cx={x(p.over)} cy={y(p.runs)} r={4.5} />}{(i === 0 || !clash) && <text className="worm-name" x={x(l.at.over) + 9} y={y(l.at.runs) + 4}>{l.code}</text>}</g>;
          })}
        </svg>
      </div>
      <details>
        <summary>Show as a table</summary>
        <table><thead><tr><th scope="col">After over</th>{lines.map((l) => <th key={l.code} scope="col">{l.code}</th>)}</tr></thead>
          <tbody>{Array.from({ length: last }, (_, i) => i + 1).map((o) => <tr key={o}><th scope="row">{o}</th>{lines.map((l) => <td key={l.code}>{l.totals[o] ?? '–'}</td>)}</tr>)}</tbody></table>
      </details>
    </figure>
  );
}
