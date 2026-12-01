'use strict';
const { app, BrowserWindow, ipcMain, net, safeStorage, Notification, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const engine = require('./engine');
const { Watcher } = require('./watcher');
const { DEFAULT_RULES, rulesError, upgradeSettings } = require('./bestball');

const APP_ID = 'local.fantasylivescores.app';
const DEFAULTS = {
  filter: '', pollSeconds: 60, idleSeconds: 300, threshold: 4, notifications: true, swapAlerts: true, lineup: DEFAULT_RULES,
};

let win = null;
let saved = { ...DEFAULTS };
let startupError = null;

const file = (name) => path.join(app.getPath('userData'), name);
function readJson(name) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return null; }
}
function writeJson(name, data) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(`${file(name)}.tmp`, JSON.stringify(data));
  fs.renameSync(`${file(name)}.tmp`, file(name));
}

// The API key is encrypted using the computer's user account (Keychain on a Mac) before it is stored.
const seal = (key) => (key && safeStorage.isEncryptionAvailable()
  ? safeStorage.encryptString(key).toString('base64') : '');
function unseal(text) {
  try { return text ? safeStorage.decryptString(Buffer.from(text, 'base64')) : ''; } catch { return ''; }
}

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const watcher = new Watcher({
  fetch: (url, options) => net.fetch(url, options),
  publish: () => send(),
  notify: (alerts) => {
    if (!saved.notifications || !Notification.isSupported()) return;
    if (win && win.isFocused()) return;
    const [a] = alerts;
    new Notification(alerts.length === 1
      ? { title: a.title, body: `${a.detail}\n${a.score}` }
      : { title: `${alerts.length} new fantasy updates`, body: alerts.slice(0, 3).map((x) => x.title === 'Final' || x.title === 'Lead change' ? `${x.title}: ${x.score}` : x.title).join('\n') })
      .on('click', () => showWindow())
      .show();
  },
  loadPlayers: () => readJson('players.json'),
  savePlayers: (cache) => writeJson('players.json', cache),
});

function snapshot() {
  const { apiKey, ...settings } = saved;
  return { ...watcher.view, settings, startupError, connecting: Boolean(saved.leagueId) && !watcher.view.connected };
}
function send() {
  if (win && !win.isDestroyed()) win.webContents.send('view', snapshot());
}

const runConfig = () => ({ ...saved, apiKey: unseal(saved.apiKey) });

let retryTimer = null;
async function resume() {
  clearTimeout(retryTimer);
  if (!saved.leagueId) return;
  startupError = null;
  const attempt = watcher.start(runConfig());
  const run = watcher.run;
  send();
  try {
    await attempt;
  } catch (error) {
    if (run !== watcher.run) return; // the user has moved on
    startupError = error.message;
    send();
    retryTimer = setTimeout(resume, error.status === 429 ? 900000 : 60000);
  }
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, arg) => {
    if (!win || event.sender !== win.webContents) return { error: 'Not allowed' };
    try { return (await fn(arg)) || {}; } catch (error) { return { error: error.message }; }
  });
}

handle('get', () => snapshot());

handle('connect', async ({ league, apiKey }) => {
  const { leagueId, season } = engine.parseLeagueInput(league);
  if (!leagueId) throw new Error('Enter your league page address or league ID number.');
  clearTimeout(retryTimer);
  const key = String(apiKey || '').trim();
  const config = { ...saved, leagueId, season: season || engine.defaultSeason(), filter: '', demo: false };
  if (!(await watcher.start({ ...config, apiKey: key }))) return {};
  saved = { ...config, apiKey: seal(key) };
  startupError = null;
  writeJson('settings.json', saved);
  send();
  return key && !saved.apiKey ? { warning: 'The API key could not be stored securely, so you will need to enter it next time.' } : {};
});

handle('demo', async () => {
  clearTimeout(retryTimer);
  await watcher.start({ ...saved, filter: '', demo: true });
});

handle('settings', (changes) => {
  const next = {};
  if ('filter' in changes) next.filter = String(changes.filter || '');
  if ('pollSeconds' in changes) next.pollSeconds = clamp(changes.pollSeconds, 30, 600, DEFAULTS.pollSeconds);
  if ('idleSeconds' in changes) next.idleSeconds = clamp(changes.idleSeconds, 60, 3600, DEFAULTS.idleSeconds);
  if ('threshold' in changes) next.threshold = clamp(changes.threshold, 0.5, 50, DEFAULTS.threshold);
  if ('notifications' in changes) next.notifications = Boolean(changes.notifications);
  if ('swapAlerts' in changes) next.swapAlerts = Boolean(changes.swapAlerts);
  if ('lineup' in changes) {
    const lineup = Object.fromEntries(Object.keys(DEFAULT_RULES).map((k) => [k, Number(changes.lineup[k])]));
    const problem = rulesError(lineup);
    if (problem) throw new Error(problem);
    next.lineup = lineup;
  }
  // A view picked while trying the sample league is not saved over the real one.
  if (watcher.view.demo) {
    const { filter, ...rest } = next;
    saved = { ...saved, ...rest };
  } else {
    saved = { ...saved, ...next };
  }
  writeJson('settings.json', saved);
  watcher.update(next);
  send();
});

handle('refresh', () => (startupError ? resume() : watcher.refresh()));

handle('disconnect', () => {
  clearTimeout(retryTimer);
  startupError = null;
  if (watcher.view.demo) {
    watcher.stop();
    resume(); // back to the real league, if there is one
    return;
  }
  const { leagueId, season, apiKey, ...rest } = saved;
  saved = { ...rest, filter: '' };
  writeJson('settings.json', saved);
  watcher.stop();
});

const isMac = process.platform === 'darwin';

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1120, height: 760, minWidth: 420, minHeight: 520,
    backgroundColor: '#0f1512', title: 'Fantasy Live Scores', show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    // A Mac needs these menus for Quit, copy and paste, and window shortcuts.
    Menu.setApplicationMenu(isMac
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null);
    saved = { ...DEFAULTS, ...readJson('settings.json') };
    // Versions before 1.2 stored only a followed team.
    if (saved.team && !saved.filter) saved.filter = `t:${saved.team}`;
    delete saved.team;
    saved = upgradeSettings(saved);
    createWindow();
    resume();
    app.on('activate', () => showWindow()); // Dock icon clicked
  });
  // On a Mac, closing the window leaves the app running until you quit it.
  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
}
