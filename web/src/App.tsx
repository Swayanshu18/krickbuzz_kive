import { useCallback, useEffect, useRef, useState } from 'react';
import { currentInnings } from '../../src/shared/scoring.ts';
import type { Ball } from '../../src/shared/types.ts';
import { alertsSupported, useAlerts } from './alerts.ts';
import { isSignedIn, setSession, useSession } from './api.ts';
import { Ask, type AskItem } from './Ask.tsx';
import { AuthDialog } from './AuthDialog.tsx';
import { Board } from './Board.tsx';
import { Chat } from './Chat.tsx';
import { Feed } from './Feed.tsx';
import { LastResult, LeagueView } from './League.tsx';
import { useLeague } from './league.ts';
import { live as match, useLive, type Live } from './live.ts';
import { Predict, usePredictions } from './Predict.tsx';
import { Scorecard } from './Scorecard.tsx';
import { TeamsAtAGlance } from './Teams.tsx';
import { Notice, Skeleton, Tabs, time, type TabItem } from './ui.tsx';

type MainTab = 'live' | 'card';
type SideTab = 'predict' | 'chat' | 'ask';
type Tab = MainTab | SideTab;
const MAIN: TabItem<MainTab>[] = [{ id: 'live', label: 'Live' }, { id: 'card', label: 'Scorecard' }];
const SIDE: TabItem<SideTab>[] = [{ id: 'predict', label: 'Predict' }, { id: 'chat', label: 'Chat' }, { id: 'ask', label: 'Ask' }];
const ALL: Tab[] = ['live', 'card', 'predict', 'chat', 'ask'];

function useWide() {
  const query = '(min-width: 960px)';
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => { const m = matchMedia(query); const fn = () => setWide(m.matches); m.addEventListener('change', fn); return () => m.removeEventListener('change', fn); }, []);
  return wide;
}

export function App() {
  const live = useLive();
  const session = useSession();
  const wide = useWide();
  const [tab, setTabState] = useState<Tab>(() => { const h = location.hash.slice(1) as Tab; return ALL.includes(h) ? h : 'live'; });
  const [main, setMain] = useState<MainTab>(tab === 'card' ? 'card' : 'live');
  const [side, setSide] = useState<SideTab>(tab === 'chat' || tab === 'ask' ? tab : 'predict');
  const [login, setLogin] = useState<null | (() => void)>(null);
  const [asked, setAsked] = useState<AskItem[]>([]);
  const { mine, add } = usePredictions(live);
  const league = useLeague(live.state?.cycle, !!live.state?.result);
  /** The Scorecard tab shows the game on now, or the league: results and the points table. */
  const [cardView, setCardView] = useState<'now' | 'league'>('now');
  const [openGame, setOpenGame] = useState<number | null>(null);

  useEffect(() => match.start(), []);
  const go = (t: Tab) => {
    setTabState(t);
    if (t === 'live' || t === 'card') setMain(t); else setSide(t);
    history.replaceState(null, '', `#${t}`);
    if (!wide) scrollTo(0, 0);
  };
  const openLeague = (cycle: number | null) => { setCardView('league'); setOpenGame(cycle); go('card'); };
  /** Run now if signed in; otherwise sign in first and then carry on with what the fan was doing. */
  const needLogin = useCallback((then: () => void) => { if (isSignedIn()) then(); else setLogin(() => then); }, []);

  const chatVisible = wide ? side === 'chat' : tab === 'chat';
  const lastChat = live.chat.at(-1)?.id;
  const readChat = useRef(lastChat);
  if (chatVisible || readChat.current === undefined) readChat.current = lastChat;
  const newChat = !chatVisible && lastChat !== readChat.current;
  const sideItems = SIDE.map((t) => (t.id === 'chat' ? { ...t, badge: newChat } : t));

  const { state } = live;
  const panel = (t: Tab) => {
    if (!state) return null;
    switch (t) {
      case 'live': return <><LastResult league={league} state={state} onOpen={openLeague} /><TeamsAtAGlance state={state} onOpen={() => { setCardView('now'); go('card'); }} onLeague={() => openLeague(null)} /><Feed live={live} admin={session?.user.role === 'admin'} /></>;
      case 'card': return (
        <div className="card-view">
          <div className="chips" role="group" aria-label="Scorecard view">
            <button type="button" aria-pressed={cardView === 'now'} onClick={() => setCardView('now')}>This match</button>
            <button type="button" aria-pressed={cardView === 'league'} onClick={() => { setCardView('league'); setOpenGame(null); }}>Results and table</button>
          </div>
          {cardView === 'now' ? <Scorecard key={state.cycle} state={state} onResults={() => openLeague(null)} /> : <LeagueView league={league} open={openGame} setOpen={setOpenGame} />}
        </div>
      );
      case 'predict': return <Predict state={state} live={live} mine={mine} onPredicted={add} needLogin={needLogin} />;
      case 'chat': return <Chat live={live} needLogin={needLogin} />;
      case 'ask': return <Ask needLogin={needLogin} items={asked} setItems={setAsked} />;
    }
  };

  return (
    <>
      <Header live={live} onLogin={() => setLogin(() => () => {})} needLogin={needLogin} />
      <Announcer live={live} />
      {!state ? (
        <main className="layout">
          <div className="column-main">
            {live.phase === 'error' ? (
              <div className="empty"><h1>The match could not be loaded</h1><p>We keep trying in the background. A server that has been asleep can take about a minute to wake up.</p><button type="button" className="button" onClick={match.retryNow}>Try now</button></div>
            ) : <><div className="board board-loading" aria-hidden="true" /><Skeleton lines={7} /></>}
          </div>
        </main>
      ) : (
        <main className={`layout${wide ? ' is-wide' : ''}`}>
          <div className="column-main">
            {live.connection === 'offline' && <p className="offline" role="status">You are offline. This is the scorecard from {time(live.asOf)}.</p>}
            <Board state={state} compact={!wide && tab !== 'live' && tab !== 'card'} />
            {wide && <Tabs className="tabs" label="Match" items={MAIN} value={main} onChange={go} panelId="panel-main" />}
            <div id="panel-main" role="tabpanel" aria-label={wide ? main : tab} className={`panel panel-${wide ? main : tab}`}>{panel(wide ? main : tab)}</div>
          </div>
          {wide && (
            <aside className="column-side" aria-label="Fan zone">
              <Tabs className="tabs" label="Fan zone" items={sideItems} value={side} onChange={go} panelId="panel-side" />
              <div id="panel-side" role="tabpanel" aria-label={side} className={`panel panel-${side}`}>{panel(side)}</div>
            </aside>
          )}
        </main>
      )}
      {state && !wide && <Tabs className="dock" label="Sections" items={[...MAIN, ...sideItems]} value={tab} onChange={go} panelId="panel-main" />}
      {login && <AuthDialog onClose={() => setLogin(null)} onDone={() => { const then = login; setLogin(null); then(); }} />}
    </>
  );
}

function Header({ live, onLogin, needLogin }: { live: Live; onLogin: () => void; needLogin: (then: () => void) => void }) {
  const session = useSession();
  const alerts = useAlerts();
  const status = live.connection === 'live' ? 'Live' : live.connection === 'offline' ? 'Offline' : 'Connecting';
  return (
    <header className="top">
      <div className="top-row">
        <a className="brand" href="/">Krikbuzz <span>Live</span></a>
        <span className={`status status-${live.connection}`} role="status">{status}{live.connection === 'live' && live.viewers > 0 && <span className="viewers">{live.viewers} watching</span>}</span>
        <div className="top-actions">
          {alertsSupported && (
            <button type="button" className={`button-icon on-dark${alerts.on ? ' is-on' : ''}`} aria-pressed={alerts.on} aria-label="Wicket alerts" title="Wicket alerts" disabled={alerts.busy} onClick={() => needLogin(() => void alerts.toggle())}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 10a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6M10 19.5a2.2 2.2 0 0 0 4 0" /></svg>
            </button>
          )}
          {session ? <button type="button" className="button-dark" onClick={() => setSession(null)} title={`Signed in as ${session.user.name}`}>Log out</button> : <button type="button" className="button-dark" onClick={onLogin}>Sign up</button>}
        </div>
      </div>
      {alerts.message && <Notice tone="error">{alerts.message}</Notice>}
    </header>
  );
}

/** Reads out the moments that matter. Every ball would be too much for a screen reader. */
function Announcer({ live }: { live: Live }) {
  const last = live.balls.at(-1);
  const seen = useRef<number | null>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    if (!last || live.connection !== 'live') return;
    if (seen.current !== null && last.seq > seen.current) {
      const message = announcement(last, live);
      if (message) setText(message);
    }
    seen.current = last.seq;
  }, [last?.seq, live.connection]);
  return <p className="sr-only" aria-live="polite">{text}</p>;
}
function announcement(b: Ball, live: Live): string {
  const score = `${b.score.runs} for ${b.score.wickets}`;
  if (live.state?.result) return live.state.result;
  if (b.wicket) return `Wicket. ${b.wicket.out} is out, ${b.wicket.kind}. ${score}.`;
  const over = live.state && currentInnings(live.state).overs.at(-1);
  return over?.complete ? `End of over ${over.over}. ${over.runs} runs. ${score}.` : '';
}
