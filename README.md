# Fantasy Live Scores

Live scores for a MyFantasyLeague best ball league: division and team views, team detail pages, alerts.

- `src/` shared scoring logic and desktop app (Electron)
- `web/` browser version; `npm run dist:web` builds `dist-web/worker.js` for a Cloudflare Worker
- `build/` packaging scripts (Windows installer, Mac installers, web)
- `npm test` runs the tests; `npm start` runs the desktop app
