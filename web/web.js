'use strict';
// Browser counterpart of the desktop app's main process.
const engine = require('./engine');
const { Watcher } = require('./watcher');
const { DEFAULT_RULES, rulesError, upgradeSettings } = require('./bestball');

const DEFAULTS = {
  filter: '', pollSeconds: 60, idleSeconds: 300, threshold: 4,
  notifications: false, swapAlerts: true, lineup: DEFAULT_RULES,
};

// Storage can be unavailable (private windows, blocked site data); the page still works.
const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
};

let saved = { ...DEFAULTS, ...read('fls-settings') };
let startupError = null;
let listener = () => {};
let retryTimer = null;
let site = {};

// MyFantasyLeague requests go through this site's relay. The API key travels in a header.
function relay(url, options) {
  const target = new URL(url);
  const query = new URLSearchParams(target.search);
  const key = query.get('APIKEY');
  query.delete('APIKEY');
  query.set('host', target.hostname);
  query.set('season', target.pathname.split('/')[1]);
  return fetch(`/api?${query}`, { signal: options.signal, headers: key ? { 'X-MFL-Key': key } : {} });
}

function notify(alerts) {
  if (!saved.notifications || !('Notification' in window)) return;
  if (Notification.permission !== 'granted' || document.hasFocus()) return;
  const [first] = alerts;
  try {
    new Notification(alerts.length === 1 ? first.title : `${alerts.length} new fantasy updates`, {
      body: alerts.length === 1 ? `${first.detail}\n${first.score}` : alerts.slice(0, 3).map((a) => a.title).join('\n'),
    });
  } catch { /* some phone browsers don't allow pop-ups from a page */ }
}

const watcher = new Watcher({
  fetch: relay,
  publish: () => listener(snapshot()),
  notify,
  loadPlayers: () => read('fls-players'),
  savePlayers: (cache) => write('fls-players', cache),
});

function snapshot() {
  const { apiKey, ...settings } = saved;
  return { ...watcher.view, settings, startupError, connecting: Boolean(saved.leagueId) && !watcher.view.connected };
}
const send = () => listener(snapshot());

async function resume() {
  clearTimeout(retryTimer);
  if (!saved.leagueId) return;
  startupError = null;
  const attempt = watcher.start(saved);
  const run = watcher.run;
  send();
  try {
    await attempt;
  } catch (error) {
    if (run !== watcher.run) return;
    startupError = error.message;
    send();
    retryTimer = setTimeout(resume, error.status === 429 ? 900000 : 60000);
  }
}

async function start() {
  try {
    const response = await fetch('/config.json');
    if (response.ok) site = await response.json();
  } catch { /* the setup screen still works */ }
  saved = upgradeSettings(saved);
  // A site set up for one league opens straight to it.
  if (site.leagueId && saved.leagueId !== site.leagueId) {
    saved = { ...saved, leagueId: site.leagueId, season: site.season || engine.defaultSeason(), apiKey: '', filter: '' };
  } else if (site.leagueId && site.season) {
    saved.season = site.season;
  }
  resume();
}

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const guard = (fn) => async (arg) => {
  try { return (await fn(arg)) || {}; } catch (error) { return { error: error.message }; }
};

window.mfl = {
  get: async () => snapshot(),
  onView: (callback) => { listener = callback; },

  connect: guard(async ({ league, apiKey }) => {
    const { leagueId, season } = engine.parseLeagueInput(league);
    if (!leagueId) throw new Error('Enter your league page address or league ID number.');
    clearTimeout(retryTimer);
    const config = {
      ...saved, leagueId, season: season || engine.defaultSeason(), filter: '', demo: false,
      apiKey: String(apiKey || '').trim(),
    };
    if (!(await watcher.start(config))) return {};
    saved = config;
    startupError = null;
    write('fls-settings', saved);
    send();
    return {};
  }),

  demo: guard(async () => {
    clearTimeout(retryTimer);
    await watcher.start({ ...saved, filter: '', demo: true });
  }),

  settings: guard(async (changes) => {
    const next = {};
    if ('filter' in changes) next.filter = String(changes.filter || '');
    if ('pollSeconds' in changes) next.pollSeconds = clamp(changes.pollSeconds, 30, 600, DEFAULTS.pollSeconds);
    if ('idleSeconds' in changes) next.idleSeconds = clamp(changes.idleSeconds, 60, 3600, DEFAULTS.idleSeconds);
    if ('threshold' in changes) next.threshold = clamp(changes.threshold, 0.5, 50, DEFAULTS.threshold);
    if ('swapAlerts' in changes) next.swapAlerts = Boolean(changes.swapAlerts);
    if ('lineup' in changes) {
      const lineup = Object.fromEntries(Object.keys(DEFAULT_RULES).map((k) => [k, Number(changes.lineup[k])]));
      const problem = rulesError(lineup);
      if (problem) throw new Error(problem);
      next.lineup = lineup;
    }
    if ('notifications' in changes) {
      next.notifications = Boolean(changes.notifications);
      // The browser only shows the permission question in response to a click, which this is.
      if (next.notifications && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    }
    const { filter, ...rest } = next;
    saved = { ...saved, ...(watcher.view.demo ? rest : next) };
    write('fls-settings', saved);
    watcher.update(next);
    send();
  }),

  refresh: guard(async () => { if (startupError) resume(); else watcher.refresh(); }),

  disconnect: guard(async () => {
    clearTimeout(retryTimer);
    startupError = null;
    if (watcher.view.demo) {
      watcher.stop();
      resume();
      return;
    }
    const { leagueId, season, apiKey, ...rest } = saved;
    saved = { ...rest, filter: '' };
    write('fls-settings', saved);
    watcher.stop();
  }),
};

// Browsers slow down or pause hidden tabs, so catch up as soon as the page is visible again.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && watcher.view.connected && Date.now() >= watcher.view.nextCheck) watcher.poll();
});

start();
