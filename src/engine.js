'use strict';
// Reading MFL data and deciding what to show: no network, no UI.
const { POSITIONS } = require('./bestball');

// MFL's JSON returns a bare object when a list has only one item.
const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const num = (v) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : 0);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function clean(text) {
  return String(text || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? match;
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return n <= 0x10ffff ? String.fromCodePoint(n) : match;
    })
    .trim();
}

function parseLeagueInput(text) {
  const t = String(text || '').trim();
  if (/^\d+$/.test(t)) return { leagueId: t, season: null };
  const season = t.match(/myfantasyleague\.com\/(\d{4})\//i);
  const id = t.match(/[?&]L=(\d+)/i) || t.match(/\/\d{4}\/home\/(\d+)/);
  return { leagueId: id ? id[1] : null, season: season ? Number(season[1]) : null };
}

function defaultSeason(today = new Date()) {
  return today.getMonth() >= 2 ? today.getFullYear() : today.getFullYear() - 1;
}

function parseLeague(data) {
  const info = data.league;
  const teams = asList(info.franchises && info.franchises.franchise);
  const names = {};
  for (const f of teams) names[f.id] = clean(f.name) || f.id;
  const groups = new Map();
  for (const d of asList(info.divisions && info.divisions.division)) {
    groups.set(d.id, { id: d.id, label: clean(d.name) || `Division ${d.id}`, ids: [] });
  }
  const other = [];
  for (const f of teams) (groups.has(f.division) ? groups.get(f.division).ids : other).push(f.id);
  const divisions = [...groups.values()].filter((g) => g.ids.length);
  if (divisions.length && other.length) divisions.push({ id: 'none', label: 'No division', ids: other });
  let host = null;
  try {
    const h = new URL(info.baseURL).hostname;
    if (h.endsWith('.myfantasyleague.com')) host = h;
  } catch { /* keep the shared server */ }
  return { name: clean(info.name), names, divisions, host };
}

function parsePlayers(data) {
  const players = {};
  for (const p of asList(data.players && data.players.player)) {
    const [last, first = ''] = String(p.name || '').split(', ');
    const pos = String(p.position || '?');
    const name = `${first} ${last}`.trim();
    players[p.id] = {
      name,
      label: `${name} (${pos}, ${p.team || '?'})`,
      pos: pos.toUpperCase(),
      team: p.team || '',
    };
  }
  return players;
}

const clockValue = (v) => (v === undefined || v === null || v === '' ? null : Math.trunc(num(v)));

function parseLive(data) {
  const live = data.liveScoring;
  const side = (f) => ({
    id: f.id,
    mflScore: num(f.score),
    players: asList(f.players && f.players.player)
      .map((p) => ({ id: p.id, score: num(p.score), clock: clockValue(p.gameSecondsRemaining) })),
  });
  const matchups = asList(live.matchup).map((m) => asList(m.franchise).map(side));
  // Byes and leagues without head-to-head games list franchises on their own.
  for (const f of asList(live.franchise)) matchups.push([side(f)]);
  return { week: String(live.week ?? '?'), matchups: matchups.filter((m) => m.length) };
}

// Seconds left in each NFL team's game. Teams without a game are left out.
function parseSchedule(data) {
  const games = asList(data.nflSchedule && data.nflSchedule.matchup);
  const clocks = {};
  for (const game of games) {
    const left = clockValue(game.gameSecondsRemaining);
    if (left === null) continue;
    for (const team of asList(game.team)) clocks[team.id] = left;
  }
  return Object.keys(clocks).length ? clocks : null;
}

// { franchiseId: { playerId: rosterStatus } }
function parseRosters(data) {
  const rosters = {};
  for (const f of asList(data.rosters && data.rosters.franchise)) {
    rosters[f.id] = {};
    for (const p of asList(f.player)) rosters[f.id][p.id] = p.status || 'ROSTER';
  }
  return rosters;
}

const matchupKey = (m) => m.map((s) => s.id).sort().join('-');
function leader(m) {
  if (m.length !== 2 || m[0].score === m[1].score) return null;
  return m[0].score > m[1].score ? m[0].id : m[1].id;
}
// Final only once nobody on either roster, bench included, can still add points.
const isFinal = (m) => m.every((s) => s.done) && m.some((s) => s.score !== 0);

// A filter is '' (whole league), 't:<franchise id>' or 'd:<division id>'.
// Returns the selected franchise ids, or null for everyone.
function members(filter, divisions) {
  const value = String(filter || '').slice(2);
  if (String(filter).startsWith('t:')) return new Set([value]);
  if (String(filter).startsWith('d:')) {
    const division = divisions.find((d) => d.id === value);
    if (division) return new Set(division.ids);
  }
  return null;
}

function selectedMatchups(snapshot, filter, divisions) {
  const chosen = members(filter, divisions);
  return snapshot.matchups.filter((m) => !chosen || m.some((s) => chosen.has(s.id)));
}

// A team view shows its whole matchup; a division view shows only its own teams' players.
function alertVisible(alert, filter, divisions) {
  const chosen = members(filter, divisions);
  if (!chosen) return true;
  if (alert.team && String(filter).startsWith('d:')) return chosen.has(alert.team);
  return alert.matchup.some((id) => chosen.has(id));
}

// Alerts for one franchise: big plays that matter and bench players taking over a spot.
function playerAlerts(side, oldScores, oldLineup, options, teamName, score) {
  const threshold = Number(options.threshold ?? 4);
  const before = new Set(oldLineup || []);
  const byId = new Map(side.entries.map((p) => [p.id, p]));
  const entered = oldLineup ? side.entries.filter((p) => p.counted && !before.has(p.id)) : [];
  const left = (oldLineup || []).filter((id) => byId.has(id) && !byId.get(id).counted).map((id) => byId.get(id));
  const replaced = new Map();
  for (const p of entered) {
    let i = left.findIndex((o) => o.pos === p.pos);
    if (i < 0) i = 0;
    // Taking over from someone who hasn't scored is just the week filling in.
    if (left[i]) {
      const [out] = left.splice(i, 1);
      if (out.score !== 0 && p.score > out.score) replaced.set(p.id, out);
    }
  }
  const alerts = [];
  for (const p of side.entries) {
    const previous = oldScores[`${side.id}:${p.id}`];
    const change = previous === undefined ? 0 : Math.round((p.score - previous) * 100) / 100;
    const big = change !== 0 && Math.abs(change) >= threshold && (p.counted || before.has(p.id));
    const out = options.swapAlerts === false ? undefined : replaced.get(p.id);
    const swap = out ? `Replaces ${out.label}, ${out.score.toFixed(2)}` : '';
    if (big) {
      const status = p.counted ? swap || 'Counting in lineup' : 'No longer in lineup';
      alerts.push({
        type: change > 0 ? 'up' : 'down',
        title: `${p.label} ${change > 0 ? '+' : ''}${change.toFixed(2)}`,
        detail: `Now ${p.score.toFixed(2)} for ${teamName} · ${status}`,
        score,
      });
    } else if (out) {
      alerts.push({
        type: 'swap',
        title: `${p.label} moves into lineup`,
        detail: `${p.score.toFixed(2)} for ${teamName} · ${swap}`,
        score,
      });
    }
  }
  return alerts;
}

// Compare a scored snapshot with the previous state. Returns { alerts, state }.
function findUpdates(snapshot, previous, names, options = {}) {
  const { matchups } = snapshot; // everything is tracked; filtering happens on screen
  const first = !previous || previous.week !== snapshot.week;
  const old = first ? {} : previous;
  const leaders = { ...old.leaders };
  const finals = new Set(old.finals || []);
  const scores = { ...old.players };
  const lineups = { ...old.lineups };
  const name = (id) => names[id] || id;
  const line = (m) => m.map((s) => `${name(s.id)} ${s.score.toFixed(2)}`).join(' vs ');
  const alerts = [];
  const seen = new Set();

  for (const m of matchups) {
    const key = matchupKey(m);
    for (const s of m) {
      if (seen.has(s.id)) continue; // a team can play two matchups in a week
      seen.add(s.id);
      const found = playerAlerts(s, old.players || {}, (old.lineups || {})[s.id], options, name(s.id), line(m));
      alerts.push(...found.map((a) => ({ ...a, team: s.id, matchup: m.map((x) => x.id) })));
      for (const p of s.entries) scores[`${s.id}:${p.id}`] = p.score;
      lineups[s.id] = s.entries.filter((p) => p.counted).map((p) => p.id);
    }
    const ahead = leader(m);
    const final = isFinal(m);
    if (ahead) {
      if (!first && !final && leaders[key] && leaders[key] !== ahead) {
        alerts.push({
          type: 'lead', title: 'Lead change', detail: `${name(ahead)} goes ahead`, score: line(m), matchup: m.map((s) => s.id),
        });
      }
      leaders[key] = ahead;
    }
    if (final && !finals.has(key)) {
      if (!first && m.length === 2) {
        alerts.push({
          type: 'final', title: 'Final', detail: 'Before stat corrections', score: line(m), matchup: m.map((s) => s.id),
        });
      }
      finals.add(key);
    } else if (!final) {
      finals.delete(key);
    }
  }
  return { alerts, state: { week: snapshot.week, leaders, finals: [...finals], players: scores, lineups } };
}

const minutes = (seconds) => (seconds === null ? null : Math.ceil(seconds / 60));
const sum = (list, key) => list.reduce((total, p) => total + (p[key] || 0), 0);

function teamDetails(side, name, division) {
  const order = (a, b) => POSITIONS.indexOf(a.pos) - POSITIONS.indexOf(b.pos) || b.score - a.score;
  const rows = side.entries.map((p) => ({ ...p, minutes: minutes(p.clock) })).sort(order);
  const lineup = rows.filter((p) => p.counted);
  const bench = rows.filter((p) => !p.counted);
  let note = '';
  if (!side.complete) note = 'Some roster or game-clock details are missing, so this team cannot be marked final.';
  if (Math.abs(side.score - side.mflScore) >= 0.005) note = `${note} MFL shows ${side.mflScore.toFixed(2)}.`.trim();
  return {
    id: side.id, name, division, score: side.score, playing: side.playing, waiting: side.waiting,
    benchAlive: side.benchAlive, final: side.done, note, opponents: [], lineup, bench, reserve: side.reserve,
    benchPoints: Math.round(sum(bench, 'score') * 100) / 100,
    minutes: {
      total: sum(rows, 'minutes'), lineup: sum(lineup, 'minutes'), bench: sum(bench, 'minutes'),
      unknown: !side.complete,
    },
  };
}

// Everything the screen needs: details for every team, plus the groups the filter selects.
function buildBoard(snapshot, names, divisions, filter) {
  const name = (id) => names[id] || id;
  const divisionOf = (id) => (divisions.find((d) => d.ids.includes(id)) || {}).label || '';
  const teams = {};
  for (const m of snapshot.matchups) {
    for (const s of m) {
      if (!teams[s.id]) teams[s.id] = teamDetails(s, name(s.id), divisionOf(s.id));
      for (const o of m) {
        if (o.id !== s.id) teams[s.id].opponents.push({ id: o.id, name: name(o.id), score: o.score });
      }
    }
  }
  const present = (ids) => ids.filter((id) => teams[id]);
  const ranked = (ids) => present(ids).sort((a, b) => teams[b].score - teams[a].score);
  if (String(filter).startsWith('t:')) {
    const groups = selectedMatchups(snapshot, filter, divisions)
      .map((m) => ({ label: 'Your matchup', ids: m.map((s) => s.id) }));
    return { teams, groups };
  }
  const chosen = members(filter, divisions);
  let groups = divisions.length ? divisions : [{ label: 'All teams', ids: Object.keys(teams) }];
  if (chosen) groups = groups.filter((g) => `d:${g.id}` === filter);
  const result = groups.map((g) => ({ label: g.label, ids: ranked(g.ids) }));
  if (!chosen) {
    const listed = new Set(groups.flatMap((g) => g.ids));
    const extra = present(Object.keys(teams).filter((id) => !listed.has(id)));
    if (extra.length) result.push({ label: 'No division', ids: extra });
  }
  return { teams, groups: result.filter((g) => g.ids.length) };
}

module.exports = {
  asList, clean, parseLeagueInput, defaultSeason, parseLeague, parsePlayers, parseLive,
  parseSchedule, parseRosters,
  members, selectedMatchups, alertVisible, findUpdates, buildBoard,
};
