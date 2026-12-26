# Krikbuzz Live

A live cricket match centre with AI. Every ball reaches every fan in well under a second, a fan who loses network gets back exactly the balls they missed, and the AI cannot invent a statistic.

**Live demo: https://krikbuzz-live-ad8k.onrender.com**

[![CI](https://github.com/Swayanshu18/krickbuzz_kive/actions/workflows/ci.yml/badge.svg)](https://github.com/Swayanshu18/krickbuzz_kive/actions/workflows/ci.yml)

The demo match (`demo`) is always live: one ball every 2.5 seconds, for ever. The live demo runs on free hosting, so if nobody has opened it for 15 minutes the first request takes about a minute.

<p>
  <img src="docs/screenshots/live-phone.png" alt="Live scoreboard and feed on a phone" width="250">
  <img src="docs/screenshots/scorecard-phone.png" alt="Scorecard on a phone" width="250">
  <img src="docs/screenshots/league-phone.png" alt="Results and points table on a phone" width="250">
</p>

![Desktop: scoreboard, ball-by-ball feed, predictions and leaderboard](docs/screenshots/live-desktop.png)

## Contents

- [Try it in two minutes](#try-it-in-two-minutes)
- [Requirements and where they are met](#requirements-and-where-they-are-met)
- [Evaluation checklist](#evaluation-checklist)
- [The three walkthrough questions](#the-three-walkthrough-questions)
- [Architecture](#architecture)
- [Run it](#run-it)
- [API](#api)
- [Tests](#tests)
- [Deploy it free](#deploy-it-free)
- [Known limits](#known-limits)

## Try it in two minutes

1. Open https://krikbuzz-live-ad8k.onrender.com on a phone or a computer. The score and the feed update by themselves.
2. **Sign up** with any email and a password of 8 characters or more.
3. **Predict**: pick the runs range for the next over. It locks when the over starts. When the over ends you get 10 points for the right range or 3 for the one next to it, and the leaderboard updates live.
4. **Chat**: send a message. A sixth message inside 10 seconds is refused (429), and abuse is blocked (422).
5. **Ask**: try "Who is the top scorer?", "What is the run rate?" or "kaun jeet raha hai?". Then try "Who was the top scorer in the 2011 World Cup?": it is refused, because that is not in the stored match.
6. **Reconnect**: turn the network off for 20 seconds and on again. The missed balls arrive first, in order, and then the live ones.
7. **Scorecard > Results and table**: the last results, old scorecards and the points table.
8. **Bell**: turn on wicket alerts.
9. **Admin**: log out, then log in with the demo admin login below and bowl a wicket or a six yourself.

### Demo admin login

Everyone who signs up is a fan. The live demo has one admin account, so that `simulate` can be tried:

| | |
|---|---|
| Email | `admin@krikbuzz.test` |
| Password | `Krikbuzz-Admin-2026` |

Log in with it and the Live tab shows a **Bowl a ball now** panel: Wicket, Six, Four, Wide, Dot. Each button bowls that ball at once, and every open screen gets it.

The same from a terminal:

```bash
curl -X POST https://krikbuzz-live-ad8k.onrender.com/api/auth/login \
  -H "content-type: application/json" \
  -d '{"email":"admin@krikbuzz.test","password":"Krikbuzz-Admin-2026"}'

curl -X POST https://krikbuzz-live-ad8k.onrender.com/api/matches/demo/simulate \
  -H "authorization: Bearer <token from the login>" \
  -H "content-type: application/json" \
  -d '{"outcome":"wicket"}'
```

With a fan's token the second call returns 403, and with no token 401.

This login exists only for the demo. The admin can bowl balls in the demo match and nothing more, and the password is not used anywhere else.

## Requirements and where they are met

| Requirement | How | Code | Tested by |
|---|---|---|---|
| M1 Auth and roles | bcrypt password hashes, signed 7-day tokens, and the role is read from the database on every admin call | `src/server/auth.ts` | `auth and roles` in `tests/contract/api.test.ts` |
| M2 Live feed and score | Every ball is a row with a `seq` that never resets. One scoring engine is used by both the server and the browser, so they cannot disagree | `src/shared/scoring.ts` | `tests/unit/scoring.test.ts`, `tests/unit/simulator.test.ts` |
| M3 Realtime and replay | A ball is stored, then sent as the same bytes to every socket. Each client has a replay cursor | `src/server/hub.ts`, `src/server/match-runtime.ts` | `realtime` in the contract tests, `npm run load` |
| M4 Predictions | The lock and "one per fan per over" are both enforced by the database, not by the app | `src/server/predictions.ts` | `predictions` in the contract tests |
| M5 Chat | 5 messages per 10 seconds; rules first, then the model, for moderation | `src/server/chat.ts`, `src/server/ai/moderation.ts` | `chat` in the contract tests |
| M6 AI | A commentary line for every ball, sent after the ball; "Ask the match" answers only from stored data | `src/server/ai/` | `tests/unit/ai.test.ts` (95 tests) |
| M7 Product quality | Mobile first, light and dark, loading, empty and error states, keyboard and screen-reader support | `web/src/` | Checked at 320, 390 and 1280 px with axe-core |
| G1 Two instances | Redis pub/sub, one leader bowls, takeover when it dies | `src/server/bus.ts`, `src/server/simulator.ts` | `npm run test:scale`, run in CI with Postgres and Redis |
| G2 Innings summary | 3 highlights when an innings ends, each checked against its own facts | `src/server/ai/summary.ts` | `innings summary` in the AI tests, `tests/contract/loop.test.ts` |
| Bonus | Wicket alerts by Web Push, an installable PWA whose scorecard works offline, voice questions | `src/server/push.ts`, `web/` | |
| Extra: a league | A season of 12 league matches between four teams, then a final between the top two. Results, old scorecards, points table, champions | `src/shared/league.ts` | `tests/unit/league.test.ts` |

## Evaluation checklist

| Area | Points | What to look at |
|---|---|---|
| Auth and roles | 10 | Only bcrypt hashes of passwords are stored. A missing, forged or unsigned token gets 401. A fan who calls `simulate` gets 403. The role is read from the database on every admin call, so a token cannot claim it |
| Live feed and data model | 12 | `GET /api/matches/demo/balls?since=0` rebuilds the exact scorecard. Overs count legal balls only. A test plays 40 full games and checks the total three independent ways after every ball |
| Realtime | 20 | `npm run load -- https://krikbuzz-live-ad8k.onrender.com`. Last run on the live link: 50 clients, every ball delivered, slowest 68 ms; 10 of 10 reconnecting clients got every missed ball |
| Predictions and leaderboard | 15 | Two identical predictions sent at the same moment: one is stored. A prediction for an over that has started gets 409. Scoring an over twice changes nothing |
| Fan chat | 10 | Messages reach everyone over the WebSocket. The limit and moderation are on the server, so they hold with two instances |
| AI features | 18 | The model never writes an answer to "Ask". Commentary is checked: every number and player in a line must be in that ball's facts, or a built-in line is used |
| Engineering | 15 | 163 tests (`npm test`), CI on every push, this README, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Bonus | +30 | Push alerts, offline PWA, voice "Ask" |

## The three walkthrough questions

The full answers, with the reasons, are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

**How does a reconnecting fan get missed balls?**
The client sends the last `seq` it has. The server keeps a cursor for that client and sends the balls after it from an in-memory log, in order. When the cursor reaches the end, the client is marked live in the same tick, so no ball can fall between "caught up" and "live". Balls are stored in Postgres before they are sent, so any ball a fan has seen can be replayed.

**How is the AI stopped from inventing stats?**
For "Ask the match" the model never writes the answer. It may only pick one query from a fixed list, and our code writes the sentence from stored balls. Anything outside the match is refused. Commentary and summaries are written by a model, so every number and player name in them is checked against the ball's facts before anyone sees the line. If a check fails, a built-in line is used.

**What breaks first at 100,000 fans?**
Reconnect storms first, then the single process that sends to every socket, then chat (not cricket), then the leaderboard query, then the rush of predictions before an over. The fix for each is in the architecture document.

## Architecture

```mermaid
flowchart LR
  B["Browser (React PWA)"]
  subgraph APP["App instance: one Node process, can be run many times"]
    API["HTTP API"]
    HUB["WebSocket hub"]
    RT["Match runtime: state and ball log"]
    SIM["Simulator: one leader bowls"]
    AI["AI: always after the ball"]
  end
  PG[("Postgres: source of truth")]
  R[("Redis: only with 2 or more instances")]
  LLM["Gemini and Groq"]
  B -- "REST: what a fan sends" --> API
  HUB -- "WebSocket: what a fan receives" --> B
  SIM --> PG
  SIM --> RT --> HUB
  API --> PG
  APP -.-> R
  AI -.-> LLM
```

The life of a ball:

1. The leader works out the next ball. It is a pure function of the match state and a seed.
2. The ball is **stored in Postgres first**.
3. It is published. Each instance checks that it is the next `seq` and sends the same bytes to every socket.
4. Only then come commentary, prediction scoring, the leaderboard, alerts and summaries. None of them can delay a ball.

**Stack:** TypeScript, Node, Fastify, `ws`, Postgres, Redis (optional), React, Vite, Vitest. AI: Gemini for commentary and Groq for questions, moderation and summaries, each the other's backup.

| Folder | What is in it |
|---|---|
| `src/shared/` | Scoring, teams, league and types, used by both the server and the browser |
| `src/server/` | API, WebSocket hub, simulator, predictions, chat, push |
| `src/server/ai/` | Commentary, Ask, moderation, summaries and the checks on what a model writes |
| `web/src/` | The React app |
| `tests/unit/`, `tests/contract/` | Unit tests, and contract tests over real HTTP and WebSocket connections |
| `scripts/` | The 50-client load test and the two-instance test |
| `docs/` | Architecture and decisions |

## Run it

You need Node 20.12 or newer. No database, Redis or API key is needed to start.

```
npm install
npm run build
npm start
```

Open http://localhost:4000. Data is kept in `.data/` by an embedded Postgres. For development with reload, use `npm run dev` and open http://localhost:5173.

To use a real database, AI or an admin account, copy `.env.example` to `.env` and fill in what you need.

| Variable | Needed | What it does |
|---|---|---|
| `DATABASE_URL` | When deployed | Postgres. Without it an embedded Postgres is used |
| `JWT_SECRET` | When deployed | Signs login tokens. At least 32 characters |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | For `simulate` | The admin account, created or updated at each start |
| `GROQ_API_KEY`, `GEMINI_API_KEY` | For AI | Either one is enough. Without a key, built-in commentary lines and rules are used |
| `REDIS_URL` | For 2 or more instances | Pub/sub, the leader lock, rate limits and viewer counts |

## API


Send `Authorization: Bearer <token>` where a login is needed. Errors look like `{ "error": "text for people", "code": "over_locked" }`.

| Request | Login | Notes |
|---|---|---|
| `GET /api/health` | | `{ "status": "ok" }` |
| `GET /api/ready` | | Database, Redis, AI and simulator status |
| `POST /api/auth/signup` | | `{ email, password, name }` gives 201 `{ token, user }` |
| `POST /api/auth/login` | | `{ email, password }` gives `{ token, user }` |
| `GET /api/matches` | | `{ matches: [...] }` |
| `GET /api/matches/:id` | | Full scorecard state |
| `GET /api/matches/:id/balls?since=<seq>` | | `{ balls: [...] }`, every stored ball after `seq` |
| `GET /api/matches/:id/games` | | The league: `{ current, next, results, table, lastSeason }`. `results` are the last 5 finished games, newest first. A game's `stage` is `league` or `final`; `next.teams` is null while the sides of a final are not decided; `lastSeason.winner` is the side that won the last final |
| `GET /api/matches/:id/games/:game` | | `{ game, state }`, the full scorecard of a finished game. 404 once its balls are dropped |
| `GET /api/matches/:id/leaderboard` | | `{ leaderboard: [...] }` |
| `POST /api/matches/:id/predictions` | Fan | `{ innings, over, bucket }`. 409 if the over has started or you already predicted it |
| `GET /api/matches/:id/predictions/me` | Fan | Your predictions and points |
| `GET /api/matches/:id/chat` | | The last 50 messages |
| `POST /api/matches/:id/chat` | Fan | `{ text }`. 429 over the limit, 422 if abusive |
| `POST /api/matches/:id/ask` | Fan | `{ question }` gives `{ answer, grounded }` |
| `POST /api/matches/:id/simulate` | Admin | `{ outcome?, count? }` bowls balls now |

`over` starts at 1, both in balls and in predictions: if the last ball has `over: 7`, the next over to predict is 8.

**WebSocket:** `/ws?matchId=demo&since=<seq>`. Missed balls come first, in order, then `{"type":"caught_up"}`, then live balls. Other message types are `hello`, `commentary`, `chat`, `over_result`, `leaderboard`, `innings_summary` and `presence`.

## Tests

| Command | Checks |
|---|---|
| `npm test` | 163 tests: unit tests, and contract tests over real HTTP and WebSocket connections |
| `npm run load -- https://krikbuzz-live-ad8k.onrender.com` | 50 clients on a live link: every ball, in order, within 1 s, plus reconnect replay |
| `REDIS_URL=... npm run test:scale` | Two instances: shared chat, limits and viewers, and takeover after a crash. Run `npm run build` first |

CI runs the typecheck, all tests, the build and the two-instance test (with real Postgres and Redis) on every push.

## Deploy it free


1. Create a Postgres database on Supabase in the Singapore region. Under **Connect**, copy the **Session pooler** connection string (port 5432) and put your database password in it. The direct string is IPv6 only on the free plan and does not work from Render. Neon also works, with its direct string, but its free plan covers about 400 hours of an always-live match a month, which is about 16 days.
2. Push this repository to GitHub. On Render choose **New > Blueprint** and select it; `render.yaml` sets up the service.
3. Fill in `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and at least one AI key. With both `GROQ_API_KEY` and `GEMINI_API_KEY`, Gemini writes the commentary and Groq handles questions, chat and summaries. Each takes over when the other runs out.
4. Render's free service sleeps after 15 minutes without traffic and takes about a minute to wake. Point a free uptime monitor at `/api/health` every 5 minutes.
5. Run `npm run load -- https://your-app.onrender.com` and check that it passes.

One free service running all month uses about 744 of Render's 750 free hours, so keep it the only one in that workspace. Redis is needed only for a second instance.

Vercel cannot host the server, because the simulator and the WebSockets need a process that keeps running.

## Known limits

- **Free hosting sleeps.** The live demo is asleep after 15 minutes without a visitor and takes about a minute to wake. While it sleeps no balls are bowled; the match carries on from where it stopped.
- **The live demo is one instance.** Redis is off there. Two instances are tested in CI, not on the live link.
- **Free AI quotas are small.** When a provider's daily limit is used up the other one takes over, and after that commentary comes from built-in lines. The feed, chat rules and "Ask" keep working.
- **Voice questions** use the browser's speech recognition, which Chrome and Edge have.
- **Wicket alerts** need a browser with Web Push. On an iPhone the app must first be added to the home screen.
