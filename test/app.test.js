'use strict';
const test = require('node:test');
const assert = require('node:assert');
const e = require('../src/engine');
const bb = require('../src/bestball');
const demo = require('../src/demo');
const { Watcher } = require('../src/watcher');

const R = { ...bb.DEFAULT_RULES, skillTotal: 7 }; // scenarios below use 7 spots
const leagueData = { league: { name: 'T', baseURL: 'https://www47.myfantasyleague.com',
  divisions: { division: [{ id: '00', name: 'East' }, { id: '01', name: '<i>West</i>' }] },
  franchises: { franchise: [{ id: '0001', name: '<b>A &amp; Co</b>', division: '00' }, { id: '0002', name: 'B', division: '01' }] } } };

// Each franchise: 1 QB, 3 RB, 5 WR, 1 TE, 1 DEF. Ids are franchise + slot.
const SLOTS = ['QB', 'RB1', 'RB2', 'RB3', 'WR1', 'WR2', 'WR3', 'WR4', 'WR5', 'TE', 'Def'];
const playersData = { players: { player: ['0001', '0002'].flatMap((f) => SLOTS.map((s) => ({
  id: f + s, name: `${s}, ${f}`, position: s.replace(/\d/, ''), team: s === 'WR5' ? 'LATE' : 'EARLY' }))) } };
const players = e.parsePlayers(playersData);
// points: { '0001QB': 10 }; late: seconds left for the LATE team
const liveData = (points = {}, early = 0, late = 3600, { week = '13', omit = [], noClock = false } = {}) => ({ liveScoring: { week, matchup: {
  franchise: ['0001', '0002'].map((f) => ({ id: f, score: '0', players: { player: SLOTS.filter((s) => !omit.includes(f + s)).map((s) => ({
    id: f + s, score: String(points[f + s] ?? 0), status: 'nonstarter',
    ...(noClock ? {} : { gameSecondsRemaining: String(s === 'WR5' ? late : early) }) })) } })) } } });
const scheduleData = (early, late) => ({ nflSchedule: { matchup: [
  { gameSecondsRemaining: String(early), team: [{ id: 'EARLY' }] }, { gameSecondsRemaining: String(late), team: [{ id: 'LATE' }] }] } });
const score = (data, schedule, rosters = null, rules = R) => bb.applyBestBall(e.parseLive(data), { players, schedule, rosters, rules });

test('league input', () => {
  assert.deepStrictEqual(e.parseLeagueInput('https://www47.myfantasyleague.com/2026/home/17268'), { leagueId: '17268', season: 2026 });
  assert.strictEqual(e.parseLeagueInput('nonsense').leagueId, null);
  assert.strictEqual(e.defaultSeason(new Date(2027, 0, 5)), 2026);
});

test('best lineup matches an exhaustive search', () => {
  let seed = 7; const rand = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let round = 0; round < 600; round += 1) {
    const rules = round % 2 ? R : { ...R, rbMin: 1, rbMax: 4, wrMin: 1, wrMax: 5 };
    const entries = Array.from({ length: 6 + rand(9) }, (_, i) => ({ id: `p${i}`, pos: ['QB', 'RB', 'RB', 'WR', 'WR', 'WR', 'TE', 'DEF'][rand(8)], score: rand(40) - 3 }));
    const caps = { QB: [rules.qb, rules.qb], RB: [0, rules.rbMax], WR: [0, rules.wrMax], TE: [rules.te, rules.te], DEF: [rules.def, rules.def] };
    let best = null;
    for (let mask = 0; mask < 2 ** entries.length; mask += 1) {
      const pick = entries.filter((_, i) => mask & (1 << i));
      const n = (pos) => pick.filter((p) => p.pos === pos).length;
      if (['QB', 'RB', 'WR', 'TE', 'DEF'].some((p) => n(p) > caps[p][1]) || n('RB') + n('WR') > rules.skillTotal) continue;
      // Only compare rosters able to field a fully legal lineup.
      const filled = n('QB') + n('TE') + n('DEF');
      const need = ['QB', 'TE', 'DEF'].reduce((s, p) => s + Math.min(caps[p][1], entries.filter((x) => x.pos === p).length), 0);
      if (filled !== need || n('RB') + n('WR') !== rules.skillTotal || n('RB') < rules.rbMin || n('WR') < rules.wrMin) continue;
      const sum = pick.reduce((s, p) => s + p.score, 0);
      if (best === null || sum > best) best = sum;
    }
    if (best !== null) assert.strictEqual(bb.bestLineup(entries, rules).reduce((s, p) => s + p.score, 0), best, `round ${round}`);
  }
});

test('default lineup: 6 RB/WR within 1-3 RB and 3-5 WR', () => {
  const mk = (pos, scores) => scores.map((score, i) => ({ id: pos + i, pos, score }));
  const count = (pick, pos) => pick.filter((p) => p.pos === pos).length;
  assert.strictEqual(bb.DEFAULT_RULES.skillTotal, 6);
  const heavy = bb.bestLineup([...mk('RB', [30, 29, 28, 27]), ...mk('WR', [5, 4, 3, 2, 1])]);
  assert.deepStrictEqual([count(heavy, 'RB'), count(heavy, 'WR')], [3, 3]);
  const wide = bb.bestLineup([...mk('RB', [3, 2, 1]), ...mk('WR', [9, 9, 9, 9, 9, 9])]);
  assert.deepStrictEqual([count(wide, 'RB'), count(wide, 'WR')], [1, 5]);
  assert.strictEqual(bb.rulesError(bb.DEFAULT_RULES), null);
  assert.ok(bb.rulesError({ ...R, skillTotal: 9 }));
  assert.ok(bb.rulesError({ ...R, rbMin: 4 }));
});

test('saved settings move to 6 spots once; custom lineups are kept', () => {
  const up = bb.upgradeSettings;
  assert.strictEqual(up({ lineup: { ...R } }).lineup.skillTotal, 6);
  assert.strictEqual(up({ lineup: { ...R, rbMax: 4 } }).lineup.skillTotal, 7);
  assert.strictEqual(up({ ...up({}), lineup: { ...R } }).lineup.skillTotal, 7);
});

test('a bench player yet to play keeps the matchup open, then takes a spot', () => {
  const l = e.parseLeague(leagueData);
  const base = { '0001QB': 20, '0001WR1': 9, '0001WR2': 8, '0001WR3': 7, '0001WR4': 2, '0001RB1': 6, '0001RB2': 5, '0001RB3': 4, '0002QB': 70 };
  const before = score(liveData(base, 0, 3600), scheduleData(0, 3600));
  const [a] = before.matchups[0];
  assert.strictEqual(a.score, 61);
  assert.strictEqual(before.matchups[0][1].score, 70);
  assert.deepStrictEqual([a.waiting, a.benchAlive, a.done], [1, 1, false]);
  let r = e.findUpdates(before, null, l.names);
  assert.strictEqual(before.matchups.flat().some((x) => x.playing), false);
  const during = score(liveData({ ...base, '0001WR5': 21 }, 0, 1800), scheduleData(0, 1800));
  r = e.findUpdates(during, r.state, l.names);
  assert.strictEqual(during.matchups[0][0].score, 80);
  assert.strictEqual(during.matchups.flat().some((x) => x.playing), true);
  assert.deepStrictEqual(r.alerts.map((x) => x.type), ['up', 'lead']);
  assert.match(r.alerts[0].detail, /Replaces 0001 WR4/);
  const end = score(liveData({ ...base, '0001WR5': 21 }, 0, 0), scheduleData(0, 0));
  r = e.findUpdates(end, r.state, l.names);
  assert.deepStrictEqual(r.alerts.map((x) => x.type), ['final']);
});

test('small gain that takes a spot raises a swap alert, which can be turned off', () => {
  const l = e.parseLeague(leagueData);
  const base = { '0001WR1': 9, '0001WR2': 8, '0001WR3': 7, '0001WR4': 6, '0001RB1': 6, '0001RB2': 5, '0001RB3': 4, '0001WR5': 3 };
  const first = e.findUpdates(score(liveData(base, 0, 900), null), null, l.names);
  const next = score(liveData({ ...base, '0001WR5': 5 }, 0, 800), null);
  assert.deepStrictEqual(e.findUpdates(next, first.state, l.names).alerts.map((x) => x.type), ['swap']);
  assert.strictEqual(e.findUpdates(next, first.state, l.names, { swapAlerts: false }).alerts.length, 0);
});

test('clocks and rosters', () => {
  // Bench entries without a clock take the NFL schedule.
  let a = score(liveData({}, 0, 0, { noClock: true }), e.parseSchedule(scheduleData(0, 3600))).matchups[0][0];
  assert.deepStrictEqual([a.waiting, a.done], [1, false]);
  // A zeroed player clock does not overrule a game still to come.
  a = score(liveData({}, 0, 0), e.parseSchedule(scheduleData(0, 3600))).matchups[0][0];
  assert.strictEqual(a.waiting, 1);
  // No clock from anywhere: never final.
  a = score(liveData({ '0001QB': 3 }, 0, 0, { noClock: true }), null).matchups[0][0];
  assert.deepStrictEqual([a.complete, a.done], [false, false]);
  // Active-roster player missing from the live feed is still counted as yet to play.
  const rosters = e.parseRosters({ rosters: { franchise: [{ id: '0001', player: [{ id: '0001WR5', status: 'ROSTER' }] }] } });
  a = score(liveData({}, 0, 0, { omit: ['0001WR5'] }), e.parseSchedule(scheduleData(0, 3600)), rosters).matchups[0][0];
  assert.strictEqual(a.waiting, 1);
  // Taxi squad and injured reserve never count.
  for (const status of ['TAXI_SQUAD', 'INJURED_RESERVE']) {
    a = score(liveData({ '0001WR5': 50 }, 0, 600), null, { '0001': { '0001WR5': status } }).matchups[0][0];
    assert.deepStrictEqual([a.score, a.playing], [0, 0]);
  }
  // A feed with only a starting lineup is not enough to call a final.
  a = score(liveData({ '0001QB': 3 }, 0, 0, { omit: ['0001WR5'] }), e.parseSchedule(scheduleData(0, 0))).matchups[0][0];
  assert.strictEqual(a.done, false);
});

test('team details: lineup, bench, minutes, reserve and MFL differences', () => {
  const l = e.parseLeague(leagueData);
  const points = Object.fromEntries(['QB', 'WR1', 'WR2', 'WR3', 'WR4', 'RB1', 'RB2', 'RB3'].map((x) => [`0001${x}`, 5]));
  const rosters = { '0001': { '0001RB1': 'ROSTER' } };
  const s = score(liveData(points, 0, 1830), null, rosters);
  const { teams, groups } = e.buildBoard(s, l.names, l.divisions, '');
  assert.deepStrictEqual(groups.map((g) => g.label), ['East', 'West']);
  const t = teams['0001'];
  assert.deepStrictEqual([t.name, t.division, t.lineup.length, t.bench.length], ['A & Co', 'East', 10, 1]);
  assert.deepStrictEqual(t.minutes, { total: 31, lineup: 0, bench: 31, unknown: false });
  assert.deepStrictEqual([t.bench[0].id, t.bench[0].name, t.bench[0].nflTeam, t.bench[0].needs], ['0001WR5', '0001 WR5', 'LATE', 5]);
  assert.match(t.note, /MFL shows 0.00/);
  const ir = score(liveData(points, 0, 0), null, { '0001': { '0001WR5': 'INJURED_RESERVE' } });
  assert.strictEqual(e.buildBoard(ir, l.names, l.divisions, '').teams['0001'].reserve[0].name, '0001 WR5');
});

test('"to count" is exactly the smallest gain that earns a spot', () => {
  let seed = 11; const rand = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let round = 0; round < 150; round += 1) {
    const entries = Array.from({ length: 16 }, (_, i) => ({ id: `p${String(i).padStart(2, '0')}`, pos: ['QB', 'RB', 'RB', 'WR', 'WR', 'WR', 'TE', 'DEF'][rand(8)], score: rand(3000) / 100 }));
    const inside = new Set(bb.bestLineup(entries, R).map((p) => p.id));
    for (const p of entries.filter((x) => !inside.has(x.id))) {
      const needs = bb.pointsToCount(entries, p.id, R);
      if (needs === null) continue;
      const counts = (gain) => bb.bestLineup(entries.map((x) => (x.id === p.id ? { ...x, score: Math.round((x.score + gain) * 100) / 100 } : x)), R).some((x) => x.id === p.id);
      assert.ok(counts(needs) && !counts(Math.round((needs - 0.01) * 100) / 100), `round ${round} ${p.id}`);
    }
  }
});

test('filtering by division or team', () => {
  const names = { a: 'A', b: 'B', c: 'C', d: 'D' };
  const divisions = [{ id: '00', label: 'East', ids: ['a', 'c'] }, { id: '01', label: 'West', ids: ['b', 'd'] }];
  const side = (id, total) => ({ id, score: total, mflScore: total, entries: [], reserve: [], playing: 0, waiting: 0, benchAlive: 0, complete: true, done: false });
  const s = { week: '1', matchups: [[side('a', 1), side('b', 2)], [side('c', 9), side('d', 3)]] };
  const east = e.buildBoard(s, names, divisions, 'd:00');
  assert.deepStrictEqual(east.groups, [{ label: 'East', ids: ['c', 'a'] }]);
  assert.strictEqual(Object.keys(east.teams).length, 4, 'opponents stay viewable');
  assert.deepStrictEqual(e.buildBoard(s, names, divisions, 't:b').groups, [{ label: 'Your matchup', ids: ['a', 'b'] }]);
  assert.strictEqual(e.buildBoard(s, names, divisions, '').groups.length, 2);
  const play = { team: 'b', matchup: ['a', 'b'] };
  assert.strictEqual(e.alertVisible(play, 'd:00', divisions), false);
  assert.strictEqual(e.alertVisible(play, 'd:01', divisions), true);
  assert.strictEqual(e.alertVisible(play, 't:a', divisions), true);
  assert.strictEqual(e.alertVisible({ matchup: ['a', 'b'] }, 'd:00', divisions), true);
  assert.strictEqual(e.alertVisible({ matchup: ['c', 'd'] }, 't:a', divisions), false);
});

test('watcher: switching views keeps the alert history', async () => {
  const w = new Watcher({ fetch: null, publish: () => {}, notify: () => {}, loadPlayers: () => null, savePlayers: () => {} });
  await w.start({ demo: true, filter: '', threshold: 1, lineup: R });
  for (let i = 0; i < 6; i += 1) await w.poll();
  const all = w.view.alerts.length;
  assert.ok(all > 0);
  w.update({ filter: 'd:00' });
  assert.deepStrictEqual(w.view.groups.map((g) => g.label), ['East']);
  assert.ok(w.view.alerts.length <= all);
  w.update({ filter: 'd:nope' }); assert.strictEqual(w.view.filter, '');
  assert.strictEqual(w.view.alerts.length, all);
  w.stop();
});

test('watcher: asks for bench details, polls, backs off, applies lineup changes', async () => {
  const calls = []; let fail = 0; let failSchedule = false; let cache = { season: 2026, at: Date.now(), players: {} };
  const fetch = async (url) => {
    calls.push(url);
    if (fail || (failSchedule && url.includes('nflSchedule'))) return { ok: false, status: fail || 500 };
    const body = url.includes('TYPE=league&') ? leagueData : url.includes('TYPE=players') ? playersData
      : url.includes('nflSchedule') ? scheduleData(900, 3600) : url.includes('TYPE=rosters') ? { rosters: { franchise: [] } }
        : liveData({ '0001QB': 10, '0001RB3': 8 }, 900);
    return { ok: true, json: async () => body };
  };
  const w = new Watcher({ fetch, publish: () => {}, notify: () => {}, loadPlayers: () => cache, savePlayers: (c) => { cache = c; } });
  await w.start({ leagueId: '17268', season: 2026, apiKey: 'K', filter: '', pollSeconds: 60, idleSeconds: 300, threshold: 4, lineup: R });
  assert.ok(cache.players['0001QB'].pos, 'old player cache is refreshed');
  assert.ok(calls.some((u) => u.startsWith('https://www47.') && u.includes('TYPE=liveScoring') && u.includes('DETAILS=1')));
  assert.ok(calls.some((u) => u.includes('TYPE=nflSchedule') && u.includes('W=13') && !u.includes('APIKEY')));
  const wait = () => Math.round((w.view.nextCheck - Date.now()) / 1000);
  assert.strictEqual(wait(), 60);
  const n = calls.length; await w.poll();
  assert.strictEqual(calls.slice(n).filter((u) => u.includes('rosters')).length, 0);
  assert.strictEqual(w.view.cards['0001'].score, 18);
  w.update({ lineup: { ...R, qb: 0 } });
  assert.strictEqual(w.view.cards['0001'].score, 8); assert.strictEqual(w.view.alerts.length, 0);
  failSchedule = true; await w.poll(); assert.strictEqual(w.view.error, null);
  fail = 429; await w.poll(); assert.strictEqual(wait(), 900); assert.ok(w.view.groups.length);
  const pending = w.poll(); w.stop(); await pending; assert.strictEqual(w.view.connected, false);
});

test('sample league plays through to finals', () => {
  const l = e.parseLeague(demo.league); const p = e.parsePlayers(demo.players); const next = demo.createGame();
  let state = null; const types = new Set(); let last;
  for (let i = 0; i < 45; i += 1) {
    const { live, schedule } = next();
    last = bb.applyBestBall(e.parseLive(live), { players: p, schedule: e.parseSchedule(schedule), rosters: null, rules: R });
    const r = e.findUpdates(last, state, l.names); state = r.state; r.alerts.forEach((a) => types.add(a.type));
  }
  assert.ok(['up', 'final'].every((t) => types.has(t)), [...types].join());
  assert.ok(last.matchups.flat().every((s) => s.done));
});
