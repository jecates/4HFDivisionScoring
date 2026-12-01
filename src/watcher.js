'use strict';
// Polls MFL (or the sample game) and publishes a view of the league.
const engine = require('./engine');
const demo = require('./demo');
const bestball = require('./bestball');

const SHARED = 'api.myfantasyleague.com';
const DAY = 86400000;
const HOUR = 3600000;
const PLAYER_CACHE = 3; // bump when the saved player format changes

function validFilter(filter, league) {
  const value = String(filter || '');
  const known = (value.startsWith('t:') && Object.hasOwn(league.names, value.slice(2)))
    || (value.startsWith('d:') && league.divisions.some((d) => d.id === value.slice(2)));
  return known ? value : '';
}

class Watcher {
  // io: { fetch, publish, notify, loadPlayers, savePlayers }
  constructor(io) {
    this.io = io;
    this.run = 0;
    this.reset();
  }

  reset() {
    this.run += 1; // anything still in flight belongs to an old run and is ignored
    clearTimeout(this.timer);
    this.config = null;
    this.league = null;
    this.players = {};
    this.playersAt = 0;
    this.snapshot = null;
    this.nflClocks = null;
    this.rosters = null;
    this.rostersAt = 0;
    this.state = null;
    this.alerts = [];
    this.game = null;
    this.failures = 0;
    this.busy = false;
    this.view = { connected: false, alerts: [], groups: [], teams: [], cards: {}, divisions: [] };
  }

  stop() {
    this.reset();
    this.io.publish(this.view);
  }

  async request(config, host, type, withLeague = true, extra = {}) {
    const params = new URLSearchParams({ TYPE: type, JSON: '1', ...extra });
    if (withLeague) {
      params.set('L', config.leagueId);
      if (config.apiKey) params.set('APIKEY', config.apiKey);
    }
    let response;
    try {
      response = await this.io.fetch(`https://${host}/${config.season}/export?${params}`, {
        headers: { 'User-Agent': 'mfl-live-agent/1.0' },
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new Error('Could not reach MyFantasyLeague. Check your internet connection.');
    }
    if (!response.ok) {
      const error = new Error(response.status === 429
        ? 'MyFantasyLeague says the app is checking too often.'
        : `MyFantasyLeague returned an error (HTTP ${response.status}).`);
      error.status = response.status;
      throw error;
    }
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error('MyFantasyLeague sent a reply the app could not read.');
    }
    if (data.error) {
      throw new Error(`MyFantasyLeague says: ${data.error.$t || data.error}`);
    }
    return data;
  }

  async loadPlayers(config) {
    let cache = this.io.loadPlayers();
    if (!cache || cache.version !== PLAYER_CACHE || cache.season !== config.season || Date.now() - cache.at >= DAY) {
      const data = await this.request(config, SHARED, 'players', false);
      cache = { version: PLAYER_CACHE, season: config.season, at: Date.now(), players: engine.parsePlayers(data) };
      this.io.savePlayers(cache);
    }
    return cache;
  }

  // Live scores, plus what best ball needs to know who can still play.
  async fetchScores(config, host) {
    // DETAILS=1 is what makes MFL include bench players.
    const live = engine.parseLive(await this.request(config, host, 'liveScoring', true, { DETAILS: '1' }));
    // These two only add detail, so a failure doesn't stop the scores (a rate limit still does).
    const optional = (promise) => promise.catch((error) => {
      if (error.status === 429) throw error;
      return null;
    });
    const week = /^\d+$/.test(live.week) ? { W: live.week } : {};
    const rostersDue = Date.now() - this.rostersAt >= HOUR;
    const [schedule, rosters] = await Promise.all([
      optional(this.request(config, SHARED, 'nflSchedule', false, week).then(engine.parseSchedule)),
      rostersDue ? optional(this.request(config, host, 'rosters').then(engine.parseRosters)) : null,
    ]);
    return { live, schedule, rosters };
  }

  sample() {
    const { live, schedule } = this.game();
    return { live: engine.parseLive(live), schedule: engine.parseSchedule(schedule), rosters: null };
  }

  receive({ live, schedule, rosters }) {
    this.nflClocks = schedule;
    if (rosters) {
      this.rosters = rosters;
      this.rostersAt = Date.now();
    }
    this.apply(live);
  }

  // Throws if the league cannot be read, leaving nothing connected.
  async start(config) {
    this.reset();
    const run = this.run;
    let league;
    let playerCache;
    let first;
    if (config.demo) {
      league = engine.parseLeague(demo.league);
      playerCache = { at: Date.now(), players: engine.parsePlayers(demo.players) };
      this.game = demo.createGame();
    } else {
      league = engine.parseLeague(await this.request(config, SHARED, 'league'));
      playerCache = await this.loadPlayers(config);
      first = await this.fetchScores(config, league.host || SHARED);
    }
    if (run !== this.run) return false;
    if (config.demo) first = this.sample();
    this.config = { ...config };
    this.config.filter = validFilter(this.config.filter, league);
    this.league = league;
    this.players = playerCache.players;
    this.playersAt = playerCache.at;
    this.view = {
      connected: true,
      demo: Boolean(config.demo),
      leagueName: league.name || `League ${config.leagueId}`,
      teams: Object.entries(league.names)
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      divisions: league.divisions.map(({ id, label }) => ({ id, label })),
      alerts: [],
      groups: [],
      cards: {},
    };
    this.receive(first);
    return true;
  }

  apply(snapshot) {
    const { filter, threshold, swapAlerts } = this.config;
    const rules = this.config.lineup || bestball.DEFAULT_RULES;
    const scored = bestball.applyBestBall(snapshot, {
      players: this.players, schedule: this.nflClocks, rosters: this.rosters, rules,
    });
    if (this.config.demo) {
      // The sample league has no real MFL total to compare with.
      for (const side of scored.matchups.flat()) side.mflScore = side.score;
    }
    const result = engine.findUpdates(scored, this.state, this.league.names, { threshold, swapAlerts });
    // A new week starts with a clean feed.
    if (this.state && this.state.week !== snapshot.week) this.alerts = [];
    this.state = result.state;
    this.snapshot = snapshot;
    this.failures = 0;
    const time = Date.now();
    // Alerts for the whole league are kept, so switching views loses nothing.
    this.alerts = [...result.alerts.map((a) => ({ ...a, time })).reverse(), ...this.alerts].slice(0, 1000);
    const { divisions } = this.league;
    const visible = (a) => engine.alertVisible(a, filter, divisions);
    const board = engine.buildBoard(scored, this.league.names, divisions, filter);
    const live = engine.selectedMatchups(scored, filter, divisions).some((m) => m.some((s) => s.playing > 0));
    Object.assign(this.view, {
      week: snapshot.week,
      filter,
      live,
      alerts: this.alerts.filter(visible).slice(0, 200),
      groups: board.groups,
      cards: board.teams,
      lastChecked: time,
      error: null,
    });
    this.schedule(this.interval(live));
    const news = result.alerts.filter(visible);
    if (news.length) this.io.notify(news);
  }

  interval(live) {
    if (this.config.demo) return 4;
    return live ? this.config.pollSeconds : this.config.idleSeconds;
  }

  schedule(seconds) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poll(), seconds * 1000);
    this.view.nextCheck = Date.now() + seconds * 1000;
    this.io.publish(this.view);
  }

  async poll() {
    if (!this.config || this.busy) return;
    const run = this.run;
    this.busy = true;
    try {
      if (!this.config.demo && Date.now() - this.playersAt >= DAY) {
        const cache = await this.loadPlayers(this.config);
        if (run !== this.run) return;
        this.players = cache.players;
        this.playersAt = cache.at;
      }
      const scores = this.config.demo
        ? this.sample()
        : await this.fetchScores(this.config, this.league.host || SHARED);
      if (run !== this.run) return;
      this.receive(scores);
    } catch (error) {
      if (run !== this.run) return;
      this.failures += 1;
      this.view.error = error.message;
      const wait = error.status === 429 ? 900 : Math.min(900, 60 * 2 ** Math.min(this.failures, 4));
      this.schedule(wait);
    } finally {
      if (run === this.run) this.busy = false;
    }
  }

  refresh() {
    // Ignore rapid clicks, and never override a "checking too often" pause.
    if (!this.config || Date.now() - this.view.lastChecked < 15000) return;
    if (this.view.error && this.view.error.includes('too often')) return;
    this.poll();
  }

  // Apply new settings without reconnecting.
  update(changes) {
    if (!this.config) return;
    const lineupChanged = 'lineup' in changes
      && JSON.stringify(changes.lineup) !== JSON.stringify(this.config.lineup);
    Object.assign(this.config, changes);
    this.config.filter = validFilter(this.config.filter, this.league);
    // Start comparing afresh so a settings change isn't reported as scoring.
    if (lineupChanged) {
      this.state = null;
      this.alerts = [];
    }
    const error = this.view.error;
    const checked = this.view.lastChecked;
    const next = this.view.nextCheck;
    this.apply(this.snapshot);
    // Re-drawing is not a new check: keep the real times and any warning.
    this.view.lastChecked = checked;
    this.view.error = error;
    const wait = error
      ? Math.max(1, (next - Date.now()) / 1000)
      : Math.max(1, this.interval(this.view.live) - (Date.now() - checked) / 1000);
    this.schedule(wait);
  }
}

module.exports = { Watcher };
