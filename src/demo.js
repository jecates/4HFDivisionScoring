'use strict';
// An invented best ball league that plays out on screen so the app can be tried without a real one.

const TEAMS = [
  ['0001', 'Gridiron Goats', '00'], ['0002', 'Sunday Scaries', '01'],
  ['0003', 'Fourth and Long', '00'], ['0004', 'The Audibles', '01'],
  ['0005', 'Waiver Wizards', '00'], ['0006', 'Pylon Pirates', '01'],
  ['0007', 'Blitz Brigade', '00'], ['0008', 'Hail Marys', '01'],
];
const ROSTER = ['QB', 'QB', 'RB', 'RB', 'RB', 'RB', 'WR', 'WR', 'WR', 'WR', 'WR', 'WR', 'TE', 'TE', 'Def', 'Def'];
const NFL = ['DM1', 'DM2', 'DM3']; // early, afternoon and night games
const KICKOFF = [0, 8, 16]; // update number at which each game starts
const STEP = 300; // game seconds that pass per update

const roster = TEAMS.flatMap(([franchise], t) => ROSTER.map((position, i) => ({
  id: `${franchise}-${i}`, franchise, position, game: (t + i) % 3, number: t * ROSTER.length + i + 1,
})));

const league = {
  league: {
    name: 'Sample League',
    divisions: { division: [{ id: '00', name: 'East' }, { id: '01', name: 'West' }] },
    franchises: { franchise: TEAMS.map(([id, name, division]) => ({ id, name, division })) },
  },
};

const players = {
  players: {
    player: roster.map((p) => ({ id: p.id, name: `${p.number}, Player`, position: p.position, team: NFL[p.game] })),
  },
};

function createGame(random = Math.random) {
  const points = new Map(roster.map((p) => [p.id, 0]));
  let update = 0;
  const left = (game) => Math.max(0, Math.min(3600, 3600 - (update - KICKOFF[game]) * STEP));
  function play() {
    update += 1;
    for (const p of roster) {
      const before = Math.max(0, Math.min(3600, 3600 - (update - 1 - KICKOFF[p.game]) * STEP));
      if (before === 0 || update <= KICKOFF[p.game]) continue;
      let gain = random() * 1.4;
      if (random() < 0.03) gain += 4 + random() * 4;
      points.set(p.id, Math.round((points.get(p.id) + gain) * 100) / 100);
    }
  }
  for (let i = 0; i < 12; i += 1) play(); // start with the early games finished

  let started = false;
  return function next() {
    if (started) play();
    started = true;
    const side = ([id]) => ({
      id, score: '0',
      players: {
        player: roster.filter((p) => p.franchise === id).map((p) => ({
          id: p.id, score: points.get(p.id).toFixed(2), gameSecondsRemaining: String(left(p.game)), status: 'nonstarter',
        })),
      },
    });
    const matchup = [0, 2, 4, 6].map((i) => ({ franchise: [side(TEAMS[i]), side(TEAMS[i + 1])] }));
    return {
      live: { liveScoring: { week: '1', matchup } },
      schedule: { nflSchedule: { matchup: NFL.map((id, g) => ({ gameSecondsRemaining: String(left(g)), team: [{ id }] })) } },
    };
  };
}

module.exports = { league, players, createGame };
