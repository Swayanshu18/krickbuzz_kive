# Krikbuzz Live

A live cricket match centre. Every ball reaches every fan in well under a second, a fan who loses network gets back exactly the balls they missed, and the AI cannot invent a statistic.

The demo match (`demo`) plays fictional T20 games for ever, one ball every 2.5 seconds.

## Run it

You need Node 20.12 or newer. No database, Redis or API key is needed to start.

```
npm install
npm run build
npm start
```

Open http://localhost:4000. Data is kept in `.data/` by an embedded Postgres. For development with reload, use `npm run dev` and open http://localhost:5173.

To use a real database, AI or an admin account, copy `.env.example` to `.env` and fill in what you need.

## What is in it

| Requirement | Where |
|---|---|
| M1 Auth and roles | `src/server/auth.ts`. bcrypt, 7-day tokens, role read from the database on every admin call |
| M2 Live feed and score | `src/shared/scoring.ts`, one scoring engine used by both server and browser |
| M3 Realtime and replay | `src/server/hub.ts`, `src/server/match-runtime.ts` |
| M4 Predictions | `src/server/predictions.ts` |
| M5 Chat | `src/server/chat.ts`, `src/server/ai/moderation.ts` |
| M6 AI | `src/server/ai/` |
| M7 Web app | `web/`. Mobile first, light and dark, keyboard and screen reader support |
| G1 Two instances | `src/server/bus.ts` (Redis), `docker-compose.yml` |
| G2 Innings summary | `src/server/ai/summary.ts` |
| Bonus | Wicket alerts by Web Push, offline scorecard (PWA), voice questions |
| Extra: a league | `src/shared/league.ts`. The demo is a season between four teams: 12 league matches, then a final between the top two of the table. It shows recent results with player of the match, the scorecards of the last few matches, the points table and the champions |

How it works, and why, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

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

## Test it

| Command | Checks |
|---|---|
| `npm test` | Unit and contract tests, over real HTTP and WebSocket connections |
| `npm run load -- https://your-app.example` | 50 clients on a live link: every ball, in order, within 1 s, plus reconnect replay |
| `REDIS_URL=... npm run test:scale` | Two instances: shared chat, limits and viewers, and takeover after a crash. Run `npm run build` first |

## Deploy it free

1. Create a Postgres database on Supabase in the Singapore region. Under **Connect**, copy the **Session pooler** connection string (port 5432) and put your database password in it. The direct string is IPv6 only on the free plan and does not work from Render. Neon also works, with its direct string, but its free plan covers about 400 hours of an always-live match a month, which is about 16 days.
2. Push this repository to GitHub. On Render choose **New > Blueprint** and select it; `render.yaml` sets up the service.
3. Fill in `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and at least one AI key. With both `GROQ_API_KEY` and `GEMINI_API_KEY`, Gemini writes the commentary and Groq handles questions, chat and summaries. Each takes over when the other runs out.
4. Render's free service sleeps after 15 minutes without traffic and takes about a minute to wake. Point a free uptime monitor at `/api/health` every 5 minutes.
5. Run `npm run load -- https://your-app.onrender.com` and check that it passes.

One free service running all month uses about 744 of Render's 750 free hours, so keep it the only one in that workspace. Redis is needed only for a second instance.

Vercel cannot host the server, because the simulator and the WebSockets need a process that keeps running.
