'use strict';
const $ = (id) => document.getElementById(id);
let view = null;
let previousScores = new Map();
let menu = '';
let forceSetup = false;
let selected = null; // franchise id whose details are open
let boardScroll = 0;

// Everything from the league is inserted as text, never as HTML.
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const clock = (time) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function showError(node, message) {
  node.textContent = message || '';
  node.hidden = !message;
}

const points = (value) => value.toFixed(2);
const minutesText = (team, value) => `${value}${team.minutes.unknown ? '+' : ''}`;
const playerState = (p) => (p.clock === null ? 'Time unknown'
  : p.clock === 0 ? 'Done' : p.clock >= 3600 ? 'Yet to play' : 'Playing');

function teamCard(team) {
  const ahead = team.opponents.length && team.opponents.every((o) => team.score > o.score);
  const changed = previousScores.has(team.id) && previousScores.get(team.id) !== team.score;
  const card = el('button', `team${ahead ? ' ahead' : ''}${changed ? ' changed' : ''}`);
  card.type = 'button';
  card.dataset.team = team.id;
  card.title = 'Show team details';
  const status = [];
  if (team.playing) status.push(`${team.playing} playing`);
  if (team.waiting) status.push(`${team.waiting} to play`);
  status.push(team.final ? 'Final' : `${minutesText(team, team.minutes.total)} min left`);
  if (team.benchAlive) status.push(`${team.benchAlive} on bench still alive`);
  const versus = team.opponents.map((o) => `vs ${o.name} ${points(o.score)}`);
  card.append(
    el('span', 'name', team.name),
    el('span', 'score', points(team.score)),
    el('span', 'sub', [...status, ...versus].join(' · ')),
  );
  if (team.note) card.append(el('span', 'note', team.note));
  card.addEventListener('click', () => openTeam(team.id));
  return card;
}

// columns: [heading, value(row), className]
function table(columns, rows) {
  const wrap = el('div', 'table');
  const node = el('table');
  const head = el('tr');
  head.append(...columns.map(([title, , className]) => el('th', className, title)));
  const body = el('tbody');
  for (const row of rows) {
    const line = el('tr');
    line.append(...columns.map(([, value, className]) => {
      const text = value(row);
      return el('td', `${className || ''}${text === 'Playing' ? ' on' : ''}`, text);
    }));
    body.append(line);
  }
  const header = el('thead');
  header.append(head);
  node.append(header, body);
  wrap.append(node);
  return wrap;
}

const PLAYER_COLUMNS = [
  ['Pos', (p) => p.pos],
  ['Player', (p) => p.name],
  ['NFL', (p) => p.nflTeam || '—'],
  ['Status', playerState, 'state'],
  ['Min left', (p) => (p.minutes === null ? '—' : String(p.minutes)), 'number'],
  ['Points', (p) => points(p.score), 'number'],
];
const BENCH_COLUMNS = [...PLAYER_COLUMNS, ['To count', (p) => (p.needs === null ? '—' : `+${points(p.needs)}`), 'number']];

function teamPage(team) {
  const back = el('button', 'back', '← Back to scoreboard');
  back.type = 'button';
  back.dataset.back = '1';
  back.addEventListener('click', closeTeam);

  const hero = el('div', 'hero');
  const title = el('div');
  const state = team.final ? 'Final' : team.playing ? 'Playing now' : team.waiting ? 'Players yet to play' : 'In progress';
  title.append(el('h1', '', team.name), el('p', 'muted', [team.division, state].filter(Boolean).join(' · ')));
  hero.append(title, el('div', 'score', points(team.score)));

  const stats = el('div', 'stats');
  const stat = (label, value) => {
    const box = el('div', 'stat');
    box.append(el('strong', '', value), el('span', 'sub', label));
    return box;
  };
  stats.append(
    stat('Minutes left, all players', minutesText(team, team.minutes.total)),
    stat('Minutes left, lineup', minutesText(team, team.minutes.lineup)),
    stat('Minutes left, bench', minutesText(team, team.minutes.bench)),
    stat('Players playing', String(team.playing)),
    stat('Yet to play', String(team.waiting)),
    stat('Bench points (not counting)', points(team.benchPoints)),
  );

  const parts = [back, hero];
  if (team.note) parts.push(el('p', 'note', team.note));
  parts.push(stats);
  for (const o of team.opponents) {
    const gap = Math.round((team.score - o.score) * 100) / 100;
    const standing = gap > 0 ? `ahead by ${points(gap)}` : gap < 0 ? `behind by ${points(-gap)}` : 'tied';
    const other = view.cards[o.id];
    const left = other ? `, ${other.final ? 'final' : `${minutesText(other, other.minutes.total)} min left`}` : '';
    const button = el('button', 'opponent', `vs ${o.name} ${points(o.score)} (${standing}${left})`);
    button.type = 'button';
    button.dataset.team = o.id;
    button.addEventListener('click', () => openTeam(o.id));
    parts.push(button);
  }
  parts.push(el('h3', '', `Active lineup (${team.lineup.length})`), table(PLAYER_COLUMNS, team.lineup));
  parts.push(el('h3', '', `Bench (${team.bench.length})`), table(BENCH_COLUMNS, team.bench));
  parts.push(el('p', 'hint', '"To count" is how many more points a bench player needs right now to take a lineup spot.'));
  if (team.reserve.length) {
    parts.push(el('h3', '', 'Injured reserve and taxi squad (never count)'), table([
      ['Pos', (p) => p.pos], ['Player', (p) => p.name], ['NFL', (p) => p.nflTeam || '—'],
      ['Status', (p) => (/TAXI/i.test(p.status) ? 'Taxi squad' : 'Injured reserve'), 'state'],
    ], team.reserve));
  }
  return parts;
}

function openTeam(id) {
  if (!selected) boardScroll = $('main-pane').scrollTop;
  selected = id;
  renderMain();
  $('main-pane').scrollTop = 0;
  $('detail').querySelector('button').focus({ preventScroll: true });
  $('detail').scrollIntoView({ block: 'nearest' });
}

function closeTeam() {
  const id = selected;
  selected = null;
  renderMain();
  $('main-pane').scrollTop = boardScroll;
  const card = $('board').querySelector(`[data-team="${CSS.escape(id)}"]`);
  if (card) card.focus({ preventScroll: true });
}

// Redraw the scoreboard or the open team, keeping keyboard focus where it was.
function renderMain() {
  if (selected && !view.cards[selected]) selected = null;
  const focus = document.activeElement;
  const kept = focus && $('main-pane').contains(focus) ? { ...focus.dataset } : null;
  $('board').hidden = Boolean(selected);
  $('detail').hidden = !selected;
  if (selected) {
    $('detail').replaceChildren(...teamPage(view.cards[selected]));
  } else {
    $('board').replaceChildren(...view.groups.map((group) => {
      const section = el('section', 'division');
      section.append(el('h2', '', group.label), ...group.ids.map((id) => teamCard(view.cards[id])));
      return section;
    }));
    if (!view.groups.length) $('board').append(el('p', 'muted', 'No scores for this week yet.'));
  }
  if (kept) {
    const pane = $(selected ? 'detail' : 'board');
    const again = kept.team ? pane.querySelector(`[data-team="${CSS.escape(kept.team)}"]`)
      : kept.back ? pane.querySelector('[data-back]') : null;
    if (again) again.focus({ preventScroll: true });
  }
}

// League, then divisions, then teams. Rebuilt only on change so it doesn't close while in use.
function renderMenu() {
  const key = JSON.stringify([view.divisions, view.teams]);
  if (key !== menu) {
    menu = key;
    const group = (label, options) => {
      const node = document.createElement('optgroup');
      node.label = label;
      node.append(...options);
      return node;
    };
    const parts = [new Option('Whole league', '')];
    if (view.divisions.length) parts.push(group('Divisions', view.divisions.map((d) => new Option(d.label, `d:${d.id}`))));
    parts.push(group('Teams', view.teams.map((t) => new Option(t.name, `t:${t.id}`))));
    $('filter').replaceChildren(...parts);
  }
  $('filter').value = view.filter;
}

function render(next) {
  view = next;
  const main = view.connected;
  const waiting = !main && view.connecting && !forceSetup;
  $('main').hidden = !main;
  $('waiting').hidden = !waiting;
  $('setup').hidden = main || waiting;
  if (waiting) {
    showError($('waitingError'), view.startupError);
    $('waitingHint').hidden = !view.startupError;
    $('retryButton').hidden = !view.startupError;
  }
  if (!main) {
    previousScores = new Map();
    menu = '';
    selected = null;
    if ($('settingsDialog').open) $('settingsDialog').close();
    return;
  }
  forceSetup = false;
  $('leagueName').textContent = view.leagueName;
  $('week').textContent = `Week ${view.week}`;
  $('badge').textContent = view.demo ? 'SAMPLE DATA' : view.live ? 'LIVE' : 'NO GAMES IN PROGRESS';
  $('badge').className = `badge${view.live ? ' live' : ''}`;
  $('disconnectButton').textContent = view.demo ? 'Leave sample league' : 'Disconnect league';

  renderMenu();
  renderMain();
  // Only flash a score the first time its change is drawn.
  previousScores = new Map(Object.values(view.cards).map((t) => [t.id, t.score]));

  $('alerts').replaceChildren(...view.alerts.map((alert) => {
    const item = el('li', `alert ${alert.type}`);
    const top = el('strong');
    top.append(el('span', '', alert.title), el('time', '', clock(alert.time)));
    item.append(top, el('div', '', alert.detail), el('div', 'sub', alert.score));
    return item;
  }));
  if (!view.alerts.length) {
    $('alerts').append(el('li', 'muted', 'Big plays, lead changes and final scores will appear here.'));
  }
  showError($('banner'), view.error && `${view.error} Showing the last scores received.`);
  tick();
}

function tick() {
  if (!view || !view.connected) return;
  const seconds = Math.max(0, Math.round((view.nextCheck - Date.now()) / 1000));
  const wait = seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
  $('timing').textContent = `Last updated ${clock(view.lastChecked)} · next check in ${wait}`;
  $('refreshButton').disabled = !view.demo && Date.now() - view.lastChecked < 15000;
}

$('connectForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  showError($('setupError'));
  $('connectButton').disabled = true;
  $('connectButton').textContent = 'Connecting…';
  const result = await window.mfl.connect({ league: $('league').value, apiKey: $('apiKey').value });
  $('connectButton').disabled = false;
  $('connectButton').textContent = 'Connect league';
  if (result.error) {
    showError($('setupError'), result.error);
  } else {
    $('apiKey').value = '';
    if (result.warning) showError($('banner'), result.warning);
  }
});
$('demoButton').addEventListener('click', () => window.mfl.demo());
$('retryButton').addEventListener('click', () => window.mfl.refresh());
$('changeButton').addEventListener('click', () => { forceSetup = true; render(view); });
$('refreshButton').addEventListener('click', () => window.mfl.refresh());
$('filter').addEventListener('change', () => {
  selected = null;
  boardScroll = 0;
  window.mfl.settings({ filter: $('filter').value });
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && selected && !$('settingsDialog').open) closeTeam();
});

$('settingsButton').addEventListener('click', () => {
  const s = view.settings;
  $('threshold').value = s.threshold;
  $('pollSeconds').value = s.pollSeconds;
  $('idleMinutes').value = Math.round(s.idleSeconds / 60);
  $('notifications').checked = s.notifications;
  $('swapAlerts').checked = s.swapAlerts;
  for (const input of document.querySelectorAll('[data-rule]')) input.value = s.lineup[input.dataset.rule];
  showError($('settingsError'));
  $('settingsDialog').showModal();
});
$('cancelButton').addEventListener('click', () => $('settingsDialog').close());
$('settingsForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = await window.mfl.settings({
    threshold: $('threshold').value,
    pollSeconds: $('pollSeconds').value,
    idleSeconds: Number($('idleMinutes').value) * 60,
    notifications: $('notifications').checked,
    swapAlerts: $('swapAlerts').checked,
    lineup: Object.fromEntries([...document.querySelectorAll('[data-rule]')].map((i) => [i.dataset.rule, Number(i.value)])),
  });
  if (result.error) showError($('settingsError'), result.error);
  else $('settingsDialog').close();
});
$('disconnectButton').addEventListener('click', () => {
  $('settingsDialog').close();
  window.mfl.disconnect();
});

window.mfl.onView(render);
window.mfl.get().then(render);
setInterval(tick, 1000);
