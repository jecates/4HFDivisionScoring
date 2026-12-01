// Fantasy Live Scores: website for a MyFantasyLeague best ball league.
// Paste this whole file into a Cloudflare Worker and deploy it.
//
// Optional settings (Worker > Settings > Variables and Secrets):
//   MFL_LEAGUE_ID  your league number: visitors skip setup and see that league only
//   MFL_API_KEY    (add as a Secret) for a private league
//   MFL_SEASON     the season year, if it should not be worked out from today's date
const ASSETS = __ASSETS__;

const HOST = /^(api|www\d{1,3})\.myfantasyleague\.com$/;
// Only these read-only requests are relayed. The number is how long (seconds) a reply is reused.
const TYPES = { liveScoring: 25, nflSchedule: 25, league: 600, rosters: 600, players: 21600 };
const NO_LEAGUE = new Set(['players', 'nflSchedule']);
const cache = new Map();

const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex',
};

const reply = (body, type, status = 200, extra = {}) => new Response(body, {
  status, headers: { ...HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra },
});
const json = (data, status) => reply(JSON.stringify(data), 'application/json; charset=utf-8', status);
const refuse = (status, message) => json({ error: message }, status);

async function relay(request, url, env) {
  const q = url.searchParams;
  const type = q.get('TYPE');
  const host = q.get('host') || '';
  const season = q.get('season') || '';
  if (!Object.hasOwn(TYPES, type) || !HOST.test(host) || !/^20\d\d$/.test(season)) {
    return refuse(400, 'Request not allowed.');
  }
  const params = new URLSearchParams({ TYPE: type, JSON: '1' });
  for (const name of ['W', 'DETAILS']) {
    if (/^\d{1,2}$/.test(q.get(name) || '')) params.set(name, q.get(name));
  }
  if (!NO_LEAGUE.has(type)) {
    const league = q.get('L') || '';
    if (!/^\d{1,8}$/.test(league)) return refuse(400, 'Request not allowed.');
    const only = String(env.MFL_LEAGUE_ID || '').trim();
    if (only && league !== only) return refuse(403, 'This site is set up for one league.');
    params.set('L', league);
    // The site's own key is used only for the site's own league.
    const key = request.headers.get('X-MFL-Key') || (only ? env.MFL_API_KEY : '');
    if (key) params.set('APIKEY', key);
  }

  const address = `https://${host}/${season}/export?${params}`;
  const hit = cache.get(address);
  if (hit && Date.now() - hit.at < TYPES[type] * 1000) return reply(hit.body, 'application/json; charset=utf-8');

  let response;
  let body;
  try {
    response = await fetch(address, { headers: { 'User-Agent': 'mfl-live-agent/1.0' } });
    body = await response.text();
  } catch {
    return refuse(502, 'Could not reach MyFantasyLeague.');
  }
  if (!response.ok) return refuse(response.status, 'MyFantasyLeague returned an error.');
  // Keep good replies briefly so several viewers don't multiply requests to MyFantasyLeague.
  if (!body.slice(0, 300).includes('"error"')) {
    cache.delete(address);
    cache.set(address, { at: Date.now(), body });
    if (cache.size > 40) cache.delete(cache.keys().next().value);
  }
  return reply(body, 'application/json; charset=utf-8');
}

export default {
  async fetch(request, env = {}) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405, 'Not allowed.');
    const url = new URL(request.url);
    if (url.pathname === '/api') return relay(request, url, env);
    if (url.pathname === '/config.json') {
      const leagueId = String(env.MFL_LEAGUE_ID || '').trim();
      return json({ leagueId, season: Number(env.MFL_SEASON) || null });
    }
    const asset = Object.hasOwn(ASSETS, url.pathname) ? ASSETS[url.pathname] : null;
    return asset ? reply(asset.body, asset.type) : refuse(404, 'Not found.');
  },
};
