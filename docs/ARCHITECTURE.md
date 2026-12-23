# Architecture

## The shape of the problem

One ball is written every 2.5 seconds, and it has to reach everyone at once. Writes are tiny; fan-out is the hard part. So the design is one Node process (a modular monolith) that can be run many times, not a set of microservices.

```
 Browser (React PWA)
   |  REST: everything a fan sends        |  WebSocket: everything a fan receives
   v                                      v
 +--------------------------- app instance ---------------------------+
 |  HTTP API     WebSocket hub     Match runtime (state + ball log)   |
 |  Simulator (one leader)         AI (always after the ball)         |
 +----------+------------------------------+--------------------------+
            |                              |
       Postgres                          Redis (only with 2+ instances)
  the source of truth            pub/sub, leader lock, rate limits, viewers
```

There is no separate API gateway. The host already provides TLS and load balancing, and auth and rate limits live in the app.

## The life of a ball

1. The leader works out the next ball. It is a pure function of the state and a seed.
2. It is **inserted into Postgres first**. Any ball a fan has seen can therefore be replayed.
3. It is published. Each instance checks that it is the next `seq`, adds it to an in-memory log as ready-made JSON, and sends the same bytes to every socket.
4. Only then: commentary, prediction scoring, the leaderboard, alerts and summaries. None of these can delay a ball.

If an instance receives a ball that is not the next one, a message was lost, so it reads the missing balls from Postgres. Losing Redis slows other instances down but never breaks the sequence.

## How does a reconnecting fan get missed balls?

The client sends the last `seq` it has. The server keeps a cursor per client:

1. Send the log entries after the cursor, in chunks of 100, moving the cursor each time.
2. When the cursor reaches the end of the log, mark the client live **in the same tick**.
3. Live balls skip clients that are still catching up, because the log they are reading already has those balls.

JavaScript runs a tick to completion, so no ball can arrive between "caught up" and "live". That is the gap that a "query, then subscribe" design leaves open. Replays come from memory, not the database.

The browser also checks: it ignores a `seq` it has, reloads on a gap, and treats 10 seconds of silence as a dead connection.

## How is the AI stopped from inventing stats?

**Ask the match.** The model never writes the answer. It may only choose one query from a fixed list (`stats.ts`), and our code writes the sentence from stored balls. Common questions are matched by rules with no model at all, but only if every word is understood: "top scorer" is answered, "top scorer in the 2011 World Cup" is not. Anything else gets a refusal.

**Commentary and summaries** are written by a model, so they are checked before anyone sees them. Every number and every player in the text must be in the facts it was given, and a four cannot be called a six. If a check fails, a built-in line is used. In summaries each highlight is checked against its own facts, so one player's figures cannot move to another.

**Quota.** A game has about 24 balls a minute, and a free Groq plan can be as small as 100 requests a day per model. So most lines come from a bank that the model wrote earlier with placeholders such as `{batter}`, filled in from the ball. The bank takes about 13 calls once and is kept in Postgres. On a small plan, live calls go only to wickets, fours and sixes, and only when someone is watching. The app reads the real limits from the provider's response headers. With two providers, Gemini writes commentary and Groq serves fans, and each is the other's backup. Background work stops at half the quota (80% on the commentary provider), so fans' questions and chat moderation are not starved.

## Predictions

- An over locks when its first ball is stored. The insert itself checks this in Postgres (`NOT EXISTS`), so it holds across instances.
- A unique key on fan, game, innings and over makes a second prediction impossible, even when two are sent at the same moment.
- Scoring only touches rows that have no points yet, so running it twice is safe. A new leader scores any over that was missed.
- Runs in an over include extras. Overs that were never bowled score 0.

## What breaks first at 100,000 fans?

1. **Reconnect storms.** An instance dies and its fans all return at once. Replays from memory and random back-off in the client handle this; the remaining cost is TLS handshakes, so spread fans over more, smaller instances.
2. **One process.** Sending to tens of thousands of sockets takes longer than a tick should. Run about 10 instances with Redis pub/sub, which then carries 10 messages per ball, not 100,000.
3. **Chat, not cricket.** If 1% of fans send one message a second, that is 1,000 messages to 100,000 people: 100 million sends a second. Chat needs rooms, sampling or slow mode long before the score does.
4. **The leaderboard query.** It adds up all predictions. It is cached and runs about once an over, but at this size it should become a running total.
5. **The rush of predictions** in the seconds before an over. Queue the writes and insert them in batches.

Past that, serve the score as a small JSON file from a CDN with a 1-second lifetime, and keep WebSockets for chat and predictions.

## Why does the demo look like a league?

The contract wants a match that is always live, so one game follows another without a break. Shown bare, that looks like the same game on repeat. So the games are given a shape: four teams, 12 league matches in a season with every pair meeting once at each ground, and then a final between the top two of the points table.

- **Nothing about the feed changes.** The season, the match number and the sides of a league match are worked out from the game number alone (`src/shared/league.ts`), so the browser and the server agree without a message being sent. The next ball still comes on time; there is no pause between matches, and none before the final.
- **The final is the one game whose sides are not fixed.** They depend on the table, so the instance that bowls looks them up once, just before the first ball of the final: it stores the result of the last league match, reads the season's results and takes the top two. The side that finished first bats first at its own ground. If that lookup fails, the ball is tried again half a second later.
- **Every game can be rebuilt from its balls alone.** No message says who is playing a final. Each ball names its batter and bowler, and every player belongs to one side, so the reducer reads the two sides off the first ball of a game. A fan who reconnects, a second instance and a restarted server all rebuild a final the same way as any other game.
- **The winners of the final are the champions.** A tied final goes to the side that finished higher in the league. The final does not count in the points table.
- **A result is one small row.** When the last ball of a game is bowled, its scores, winner and player of the match are stored in `match_results`. That row stays after the game's balls are deleted, so the points table covers the whole season while the database stays small.
- **Old scorecards cost nothing extra.** The balls of the last few games are already held in memory for replay. The scorecard of a finished game is rebuilt from them with the same scoring code, once, and then kept.
- **The player of the match is arithmetic, not AI:** runs, wickets, scoring rate and economy, with a little extra for the winning side. The same balls always give the same player.
- **Fans ask only when a game ends.** The browser fetches the league when the game number changes. Fifty fans asking in the same second share one database query.

## Decisions worth knowing

| Decision | Why |
|---|---|
| `ws`, not Socket.IO | The contract is plain JSON messages; Socket.IO adds its own framing |
| `seq` never resets when the match loops | A reset would break replay for anyone who was away |
| 6 finished games are kept, older balls are deleted | About 35,000 balls a day would fill a free database. Change it with `KEEP_CYCLES` |
| Results are kept for this season and the last one | One row a game is enough for the points table, for choosing the finalists and for naming the last champions |
| At most 2 password hashes at once | A burst of sign-ups must not take the CPU from the live feed |
| Moderation rules first, then the model; if the model is down, rules alone decide | Plain abuse is always blocked, and chat does not stop when an AI provider does |
| `localStorage` token with a strict content security policy | No cookies means no CSRF, and only our own scripts can run |
