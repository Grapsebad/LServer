# Lateris online server v0.8

This package is a standalone Node.js web service for Lateris rooms and spectators. It also serves the complete canvas game at its root URL. It does not modify, depend on, proxy or contact the older Scratch CloudLink server.

## Updating your existing Lateris server from v0.7.x

Extract Lateris-Server-v0.8.zip and replace the matching files at the root of your **existing Lateris server GitHub repository** with those from the ZIP. Commit the changes. Both server.js and index.html must be updated, along with package.json and package-lock.json; the ZIP also contains core.js, the tests and this README. No Render build/start configuration changes or new service are required. Manually deploy the latest commit if auto-deploy does not run. Deployment restarts the service and clears active rooms, so wait until nobody is playing.

After deployment the root URL serves v0.8. The /health endpoint should show `"features":{"roomList":true,"spectators":true}`. The v0.8 standalone client requires these capabilities. The existing protocol number and ordinary code-based player requests remain supported.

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

4. Wait for the first deployment to complete. On the service page, open its assigned HTTPS URL, e.g. `https://your-service.onrender.com`. Visiting that URL directly loads the bundled Lateris client. Visiting the same URL with `/health` appended should return JSON containing `"service":"lateris"`, `"ok":true` and `"protocol":1`.
5. Both friends can open the assigned URL. The Online game screen automatically fills the server address with the page origin. Alternatively, open the standalone downloaded HTML and type the server's assigned HTTPS address in Online game. Create a room, copy its room code or invite link, and have the other player join it. The invite link pre-fills the room code when the friend opens Online game.

Render configuration references: [Free services](https://render.com/docs/free), [Node version](https://render.com/docs/node-version), [Web services](https://render.com/docs/web-services).

## Important behaviour

- Free Render services can sleep after 15 minutes without inbound traffic. The client waits and retries when opening an online connection; a cold start may take roughly a minute. Visiting the hosted game itself may initially show Render's wake-up page.
- Free instance-hours are shared across the workspace, not allocated separately for each web service. Check Render's usage dashboard; the old and new service remain independent but share the workspace allowance.
- The server uses in-memory rooms. No database or persistent match history. A restart/redeploy invalidates its room instances. The browser retains its last confirmed position, which it can save or export. Explicitly leaving a playing room preserves a seat until expiration/restart; the seat token is held on the device/origin, not in a shared invitation.
- A room waiting for a guest expires after 10 minutes. A playing room expires after 30 minutes without an accepted move (polling does not extend this). A finished room lasts 10 minutes. A disconnected player is marked away after a 45-second presence lease; leaving explicitly marks them away immediately. No game clocks, accounts, matchmaking, chat, server-side bots, rating or rematches yet.
- Both seats are required to be present for placement. Resign ends the game immediately without altering either board score. An early resignation is stored as a legal partial game with separate winner/termination metadata; a lost room is not treated as a resignation. Games can be replayed/reviewed from Library after leaving the online match.
- The hosted page and a local HTML copy use separate browser storage origins. You can export/import old library records if you want them on the hosted page. The seat token only works for the exact server that issued the room and is not exported. One remembered online session per browser storage origin. When testing two players on one machine, use distinct browser profiles, a normal and an incognito window, or two devices. Do not use ordinary tabs in the same profile as two independent players.
- All rooms are listed by public identifier without their code or seat credentials. Public rooms accept a join by identifier; private seats require the eight-character code. Spectator access is independently allowed or refused by the server. A private game with spectators enabled can be watched without its code. The eight-character code invites exactly one guest. It is not a password for a player's seat. Seat credentials are random 192-bit browser-generated values and are sent only in JSON requests. The server validates turn, length, bounds, rules, placement, and expected move index. Stale, illegal and duplicated moves are rejected. Do not post a private room code publicly unless you are happy for a stranger to occupy the guest seat.
- This is an initial hobby implementation, not a production-grade account/authentication or DDoS system. Limits: 32 rooms, up to 16 active matches with an aggregate 128 MiB dense-board allocation budget, 8 KiB request body, bounded rate-limit state and a 360-request/minute per-address limit. Finished games release their dense board immediately. Active clients use one long poll of up to 20 seconds per seat or spectator, with immediate responses on board changes. Spectators are limited to 10 per room and 48 service-wide, have a 45-second lease, and never allocate a separate server board or extend room life. Watcher counts appear on the next poll, or on manual list refresh. The room list is fetched once on entry and only refreshed when requested (five-second client cooldown). There is no keep-awake service. Exact Render throughput and bandwidth with spectators are not yet measured.

## Local test (optional)

Install Node 22 or 24 locally, then in an extracted server folder:

```sh
npm ci
npm test
npm start
```

Open `http://localhost:3000` in two independent browser profiles, and a third if testing spectators. Create a room, join with the second profile, play several moves, refresh one profile and use Resume online game, then resign or finish and check both libraries. Test public list joining, private code joining, and a read-only viewer with Eval enabled. Stop the server with Ctrl+C. The standalone game permits local HTTP addresses only for localhost/loopback; deployed endpoints must use HTTPS.

The included automated protocol tests exercise two actual HTTP clients, room limits, guest rejection, token isolation, ordinary full-length play (including 600 pieces), stale/illegal/out-of-turn/duplicate move requests, connection polling, presence/rejoin, resignation and expiry. The full game source archive also contains canvas-client integration tests covering normal play, provisional move rendering, response delays and interruptions, rejected moves, reconnection and connection diagnostics, room discovery, private/public joining, spectator limits, read-only permissions and viewer-side evaluation.

## Protocol (for future development)

GET `/health` identifies the server and its random process instance. All commands POST JSON to `/api/v1` with `type`, `token`, and (after creation) `room` and `instance`. Create also supplies `settings`; poll supplies `since`; move supplies `ply` and `coord:[q,r]`. Commands: create, join, poll, move, resign, leave. Authenticated replies include a complete compact room state and monotonic revision. The snapshots carry move coordinates and compact metadata, not bot weights, seat tokens or rendered images. The client replays and validates each new move with the same core engine.


### v0.8 additions

`create.settings` accepts `name`, `public`, `allowSpectators` (optional; default empty/false/false). `list` returns room IDs, names, status, lengths, seat availability, privacy and viewer counts, without the playing codes or credentials. `join` can take `roomId` instead of `room` for public rooms; private rooms require the matching code when joining from the list. `watch`, `watch_poll` and `watch_leave` take `roomId`, `token`, `instance`, and `since` for polling. Spectator snapshots have `room:null` and `seat:null`. Spectators cannot use the player commands. Watcher admission/expiry does not change the match revision, player presence or turn; counts are updated on each response. Evaluation is always computed locally.
