'use strict';
// Best ball: every active-roster player can count; the highest-scoring legal lineup is the score.

const DEFAULT_RULES = { qb: 1, te: 1, def: 1, rbMin: 1, rbMax: 3, wrMin: 3, wrMax: 5, skillTotal: 6 };
const POSITIONS = ['QB', 'RB', 'WR', 'TE', 'DEF'];
const GAME_SECONDS = 3600;

// Versions before 1.2.1 saved 7 RB/WR spots as the default. Move that to the new
// default once; anything chosen afterwards (including 7) is left alone.
const RULES_VERSION = 2;
function upgradeSettings(settings) {
  if (settings.rulesVersion === RULES_VERSION) return settings;
  const old = { ...DEFAULT_RULES, skillTotal: 7 };
  const untouched = settings.lineup && Object.keys(old).every((k) => settings.lineup[k] === old[k]);
  return { ...settings, lineup: untouched ? { ...DEFAULT_RULES } : settings.lineup, rulesVersion: RULES_VERSION };
}

function rulesError(r) {
  if (!Object.keys(DEFAULT_RULES).every((k) => Number.isInteger(r[k]) && r[k] >= 0 && r[k] <= 20)) {
    return 'Lineup numbers must be whole numbers from 0 to 20.';
  }
  if (r.rbMin > r.rbMax || r.wrMin > r.wrMax) return 'A lineup minimum is higher than its maximum.';
  if (r.skillTotal < r.rbMin + r.wrMin || r.skillTotal > r.rbMax + r.wrMax) {
    return `RB and WR limits cannot add up to ${r.skillTotal} spots.`;
  }
  return null;
}

// Ties go to the lower player ID so the lineup doesn't flip back and forth between checks.
const ranked = (list) => [...list].sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
const total = (list) => Math.round(list.reduce((sum, p) => sum + p.score, 0) * 100) / 100;

// entries: [{ id, pos, score }]. Returns the players in the best legal lineup.
function bestLineup(entries, rules = DEFAULT_RULES) {
  const at = {};
  for (const pos of POSITIONS) at[pos] = ranked(entries.filter((p) => p.pos === pos));
  let skill = null;
  for (let rb = rules.rbMin; rb <= rules.rbMax; rb += 1) {
    const wr = rules.skillTotal - rb;
    if (wr < rules.wrMin || wr > rules.wrMax) continue;
    const pick = [...at.RB.slice(0, rb), ...at.WR.slice(0, wr)];
    // Fill as many spots as the roster allows first, then take the most points.
    if (!skill || pick.length > skill.length || (pick.length === skill.length && total(pick) > total(skill))) {
      skill = pick;
    }
  }
  return [...at.QB.slice(0, rules.qb), ...(skill || []), ...at.TE.slice(0, rules.te), ...at.DEF.slice(0, rules.def)];
}

const usable = (pos, rules) => ({
  QB: rules.qb > 0, RB: rules.rbMax > 0, WR: rules.wrMax > 0, TE: rules.te > 0, DEF: rules.def > 0,
}[pos] === true);

// Points a bench player must add before he takes a lineup spot (null if he can't).
function pointsToCount(entries, id, rules) {
  const start = Math.round(entries.find((p) => p.id === id).score * 100);
  const counts = (cents) => bestLineup(entries.map((p) => (p.id === id ? { ...p, score: cents / 100 } : p)), rules)
    .some((p) => p.id === id);
  let low = start;
  let high = start + 100000;
  if (!counts(high)) return null;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (counts(middle)) high = middle; else low = middle;
  }
  return (high - start) / 100;
}

// A player's remaining game time. Uses whichever of MFL's two clocks shows more time,
// so nobody is written off early. null means it cannot be determined.
function clockFor(own, player, schedule) {
  const scheduled = schedule ? schedule[player.team] ?? 0 : null;
  if (own === null) return scheduled;
  return scheduled === null ? own : Math.max(own, scheduled);
}

const INACTIVE = /INJURED|TAXI/i;

// Score one franchise. side: { id, mflScore, players: [{ id, score, clock }] }
function scoreSide(side, { players, schedule, rosters, rules }) {
  const roster = (rosters && rosters[side.id]) || {};
  const entries = [];
  let unknown = 0;
  const listed = new Set();
  const add = (id, score, own) => {
    const player = players[id];
    if (!player) { unknown += 1; return; }
    if (!usable(player.pos, rules)) return;
    entries.push({
      id, pos: player.pos, label: player.label, name: player.name, nflTeam: player.team,
      score, clock: clockFor(own, player, schedule),
    });
  };
  for (const p of side.players) {
    listed.add(p.id);
    if (!INACTIVE.test(roster[p.id] || '')) add(p.id, p.score, p.clock);
  }
  // Safety net: an active-roster player MFL left off the live feed who can still play.
  for (const [id, status] of Object.entries(roster)) {
    if (listed.has(id) || INACTIVE.test(status) || !players[id]) continue;
    if (!schedule || schedule[players[id].team] > 0) add(id, 0, null);
  }
  const lineup = bestLineup(entries, rules);
  const counted = new Set(lineup.map((p) => p.id));
  // Only the lineup itself means the live feed never sent a bench.
  const spots = rules.qb + rules.te + rules.def + rules.skillTotal;
  const benchSeen = side.players.length > spots || Object.keys(roster).length > 0;
  const complete = entries.length > 0 && benchSeen && unknown === 0 && entries.every((p) => p.clock !== null);
  const alive = entries.filter((p) => p.clock > 0);
  const score = entries.length ? total(lineup) : side.mflScore;
  return {
    id: side.id,
    score,
    mflScore: side.mflScore,
    entries: entries.map((p) => ({
      ...p,
      counted: counted.has(p.id),
      needs: !counted.has(p.id) && p.clock > 0 ? pointsToCount(entries, p.id, rules) : null,
    })),
    // Injured reserve and taxi squad: shown for reference, never scored.
    reserve: Object.entries(roster).filter(([id, status]) => INACTIVE.test(status) && players[id])
      .map(([id, status]) => ({ id, name: players[id].name, pos: players[id].pos, nflTeam: players[id].team, status })),
    playing: alive.filter((p) => p.clock < GAME_SECONDS).length,
    waiting: alive.filter((p) => p.clock >= GAME_SECONDS).length,
    benchAlive: alive.filter((p) => !counted.has(p.id)).length,
    complete,
    done: complete && alive.length === 0,
  };
}

function applyBestBall(snapshot, context) {
  return { week: snapshot.week, matchups: snapshot.matchups.map((m) => m.map((s) => scoreSide(s, context))) };
}

module.exports = {
  DEFAULT_RULES, POSITIONS, GAME_SECONDS, upgradeSettings, rulesError, bestLineup, pointsToCount, scoreSide, applyBestBall,
};
