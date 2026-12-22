import { useId, type ReactNode } from 'react';
import type { Ball } from '../../src/shared/types.ts';
import { markOf } from '../../src/shared/scoring.ts';

export type MarkKind = 'dot' | 'run' | 'four' | 'six' | 'wicket' | 'extra';
export const kindOfMark = (mark: string): MarkKind =>
  mark.startsWith('W') ? 'wicket' : mark === '4' ? 'four' : mark === '6' ? 'six' : mark === '•' ? 'dot' : /^\d$/.test(mark) ? 'run' : 'extra';

const spoken = (mark: string) => (mark === '•' ? 'no run' : mark.startsWith('W') ? 'wicket' : mark.replace('wd', ' wide').replace('nb', 'no-ball').replace('lb', ' leg byes').replace(/(\d)b$/, '$1 byes'));

/** A delivery in scorer's notation. Large marks sit beside text that says the same thing, so they are hidden from screen readers. */
export function Mark({ mark, small = false }: { mark: string; small?: boolean }) {
  return <span aria-hidden={small ? undefined : true} role={small ? 'img' : undefined} aria-label={small ? spoken(mark) : undefined} className={`mark mark-${kindOfMark(mark)}${small ? ' mark-small' : ''}`}>{mark}</span>;
}

const EXTRA = { wide: 'wide', noball: 'no-ball', bye: 'byes', legbye: 'leg byes' } as const;
export function outcomeText(b: Ball): string {
  const runs = b.runs === 1 ? '1 run' : `${b.runs} runs`;
  if (b.wicket) return `out, ${b.wicket.kind}`;
  if (b.extra) return `${EXTRA[b.extra.kind]}, ${runs}`;
  return b.runs === 0 ? 'no run' : b.runsBat === 4 ? 'four' : b.runsBat === 6 ? 'six' : runs;
}
export const markForBall = (b: Ball) => markOf(b);
export const surname = (name: string) => name.split(' ').at(-1)!;
export const time = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export interface TabItem<T extends string> { id: T; label: string; badge?: boolean }
/** Tabs with arrow-key support, following the ARIA tabs pattern. */
export function Tabs<T extends string>({ items, value, onChange, label, className, panelId }: {
  items: TabItem<T>[]; value: T; onChange: (id: T) => void; label: string; className: string; panelId: string;
}) {
  const base = useId();
  return (
    <div role="tablist" aria-label={label} className={className} onKeyDown={(e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const next = items[(items.findIndex((t) => t.id === value) + step + items.length) % items.length]!;
      onChange(next.id);
      document.getElementById(`${base}-${next.id}`)?.focus();
    }}>
      {items.map((t) => (
        <button key={t.id} id={`${base}-${t.id}`} role="tab" type="button" aria-selected={t.id === value} aria-controls={panelId}
          tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}>
          {t.label}{t.badge && <><span className="tab-badge" aria-hidden="true" /><span className="sr-only">, new</span></>}
        </button>
      ))}
    </div>
  );
}

export const Notice = ({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'error' }) =>
  <p className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : undefined}>{children}</p>;

export const Skeleton = ({ lines = 4 }: { lines?: number }) => (
  <div className="skeleton" role="status"><span className="sr-only">Loading</span>{Array.from({ length: lines }, (_, i) => <span key={i} style={{ width: `${92 - (i * 17) % 40}%` }} />)}</div>
);
