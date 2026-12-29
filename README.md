# Lateris online server v0.7

This package is a standalone Node.js web service for private Lateris rooms. It also serves the complete canvas game at its root URL. It does not modify, depend on, proxy or contact the older Scratch CloudLink server.

## Deploy on Render

1. Extract the server ZIP. In GitHub, create a **new** repository (for example, `lateris-online`). Upload the extracted files at its root, not the ZIP or an extra enclosing folder. Commit them. The root should contain `package.json`, `package-lock.json`, `server.js`, `core.js`, `index.html`, `README.md`, `server.test.js`.
2. In Render, create a **new Web Service**, connect the new repository and choose its branch. Do not edit the old CloudLink service.
3. Use these settings:

| Setting | Value |
| --- | --- |
| Language / Runtime | Node |
| Branch | Your new repository's default branch |
| Root Directory | Leave blank |
| Build Command | `npm ci` |
| Start Command | `npm start` |
| Instance Type | Free |
| Auto-Deploy | On commit (optional) |
| Health Check Path | `/health` (optional) |
| Environment Variables | None required |

The supplied package restricts Node to major versions 22–24. The server binds to Render's supplied PORT, or locally to port 3000. No dependencies, database, API keys, persistent disk or environment secrets are needed.

4. Wait for the first deployment to complete. On the service page, open its assigned HTTPS URL, e.g. `https://your-service.onrender.com`. Visiting that URL directly loads Lateris v0.7. Visiting the same URL with `/health` appended should return JSON containing `"service":"lateris"`, `"ok":true` and `"protocol":1`.
5. Both friends can open the assigned URL. The Online game screen automatically fills the server address with the page origin. Alternatively, open the standalone downloaded HTML and type the server's assigned HTTPS address in Online game. Create a room, copy its room code or invite link, and have the other player join it. The invite link pre-fills the room code when the friend opens Online game.

Render configuration references: [Free services](https://render.com/docs/free), [Node version](https://render.com/docs/node-version), [Web services](https://render.com/docs/web-services).

## Important behaviour

- Free Render services can sleep after 15 minutes without inbound traffic. The client waits and retries when opening an online connection; a cold start may take roughly a minute. Visiting the hosted game itself may initially show Render's wake-up page.
- Free instance-hours are shared across the workspace, not allocated separately for each web service. Check Render's usage dashboard; the old and new service remain independent but share the workspace allowance.
- The server uses in-memory rooms. No database or persistent match history. A restart/redeploy invalidates its room instances. The browser retains its last confirmed position, which it can save or export. Explicitly leaving a playing room preserves a seat until expiration/restart; the seat token is held on the device/origin, not in a shared invitation.
- A room waiting for a guest expires after 10 minutes. A playing room expires after 30 minutes without an accepted move (polling does not extend this). A finished room lasts 10 minutes. A disconnected player is marked away after a 45-second presence lease; leaving explicitly marks them away immediately. No game clocks, accounts, matchmaking, spectators, chat, server-side bots, rating or rematches yet.
- Both seats are required to be present for placement. Resign ends the game immediately without altering either board score. An early resignation is stored as a legal partial game with separate winner/termination metadata; a lost room is not treated as a resignation. Games can be replayed/reviewed from Library after leaving the online match.
- The hosted page and a local HTML copy use separate browser storage origins. You can export/import old library records if you want them on the hosted page. The seat token only works for the exact server that issued the room and is not exported. One remembered online session per browser storage origin. When testing two players on one machine, use distinct browser profiles, a normal and an incognito window, or two devices. Do not use ordinary tabs in the same profile as two independent players.
- The eight-character code invites exactly one guest. It is not a password for a player's seat. Seat credentials are random 192-bit browser-generated values and are sent only in JSON requests. The server validates turn, length, bounds, rules, placement, and expected move index. Stale, illegal and duplicated moves are rejected. Do not post a private room code publicly unless you are happy for a stranger to occupy the guest seat.
- This is an initial hobby implementation, not a production-grade account/authentication or DDoS system. Limits: 32 rooms, up to 16 active matches with an aggregate 128 MiB dense-board allocation budget, 8 KiB request body, bounded rate-limit state and a 360-request/minute per-address limit. Finished games release their dense board immediately. Active clients use one long poll of up to 20 seconds per seat, with immediate responses on changes. No polling occurs outside active online sessions; there is no keep-awake service.

## Local test (optional)

Install Node 22 or 24 locally, then in an extracted server folder:

```sh
npm ci
npm test
npm start
```

Open `http://localhost:3000` in two independent browser profiles. Create a room, join with the second profile, play several moves, refresh one profile and use Resume online game, then resign or finish and check both libraries. Stop the server with Ctrl+C. The standalone game permits local HTTP addresses only for localhost/loopback; deployed endpoints must use HTTPS.

The included automated protocol tests exercise two actual HTTP clients, room limits, guest rejection, token isolation, ordinary full-length play (including 600 pieces), stale/illegal/out-of-turn/duplicate move requests, connection polling, presence/rejoin, resignation and expiry. The full game source archive also contains a canvas-client integration test.

## Protocol (for future development)

GET `/health` identifies the server and its random process instance. All commands POST JSON to `/api/v1` with `type`, `token`, and (after creation) `room` and `instance`. Create also supplies `settings`; poll supplies `since`; move supplies `ply` and `coord:[q,r]`. Commands: create, join, poll, move, resign, leave. Authenticated replies include a complete compact room state and monotonic revision. The snapshots carry only move coordinates, not bot weights, player credentials or rendered images. The client replays and validates each new move with the same core engine.
