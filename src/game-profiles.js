const { DatabaseSync } = require('node:sqlite');

const GAMES = [
  { id: 'zaizai', name: '仔仔', env: 'ZAIZAI_PROFILE_DB_FILE' },
  { id: 'bigarm', name: '大臂', env: 'BIGARM_PROFILE_DB_FILE' }
];
const MODES = [
  { id: 'room', name: '好友房间', available: true },
  { id: 'matching', name: '匹配', available: false }
];
const VISIT_PAGE_SIZE = 30;
const MATCH_FIELDS = 'match_id AS id, room_name AS roomName, game_number AS gameNumber, rounds, outcome, winner_name AS winnerName, ended_at AS endedAt, participants';

function configuredProfileFiles(env = process.env) {
  return Object.fromEntries(GAMES.map(({ id, env: key }) => [
    id, env[key] || '/var/lib/xuantian-games/' + id + '-outbox/profiles.sqlite'
  ]));
}

function readOnly(filename, read) {
  if (!filename) return undefined;
  let db;
  try {
    db = new DatabaseSync(filename, { readOnly: true });
    // Keep a consistent view of the game while its server records new results.
    db.exec('BEGIN');
    return read(db);
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

function readMatch({ participants, ...match }) {
  return { ...match, participants: JSON.parse(participants) };
}

function overview(db, game, userId) {
  const loginDays = db.prepare('SELECT COUNT(*) AS count FROM login_days WHERE user_id = ?').get(userId).count;
  const totals = db.prepare(
    "SELECT mode, COUNT(*) AS games, SUM(outcome = 'win') AS wins, SUM(outcome = 'loss') AS losses, " +
    "SUM(outcome = 'draw') AS draws FROM match_results WHERE user_id = ? GROUP BY mode"
  ).all(userId);
  const modes = MODES.map((mode) => ({
    games: 0, wins: 0, losses: 0, draws: 0, ...totals.find((row) => row.mode === mode.id), ...mode
  }));
  const visits = game === 'zaizai' ? db.prepare(
    "SELECT v.id, v.room_name AS roomName, v.entered_at AS enteredAt, v.exited_at AS exitedAt, v.interrupted, " +
    "COUNT(r.match_id) AS games, COALESCE(SUM(r.outcome = 'win'), 0) AS wins, " +
    "COALESCE(SUM(r.outcome = 'loss'), 0) AS losses, COALESCE(SUM(r.outcome = 'draw'), 0) AS draws " +
    "FROM (SELECT rowid AS seq, * FROM room_visits WHERE user_id = ? ORDER BY entered_at DESC, rowid DESC LIMIT 20) v " +
    "LEFT JOIN match_results r ON r.visit_id = v.id AND r.user_id = v.user_id " +
    "GROUP BY v.id ORDER BY v.entered_at DESC, v.seq DESC"
  ).all(userId) : [];
  const matches = game === 'bigarm' ? db.prepare(
    'SELECT ' + MATCH_FIELDS + ' FROM match_results WHERE user_id = ? AND mode = ? ORDER BY ended_at DESC, rowid DESC LIMIT 20'
  ).all(userId, 'room').map(readMatch) : [];
  const data = { loginDays, modes, visits, matches };
  if (game === 'zaizai') {
    // An older game database can still provide match history before it is upgraded.
    const hasAchievements = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'achievements'").get();
    data.achievementCount = hasAchievements
      ? db.prepare('SELECT COUNT(*) AS count FROM achievements WHERE user_id = ?').get(userId).count
      : null;
  }
  return data;
}

function gameProfiles(files, userId) {
  return GAMES.map(({ id, name }) => {
    const data = readOnly(files[id], (db) => overview(db, id, userId));
    return { id, name, available: Boolean(data), ...data };
  });
}

function zaizaiVisit(files, userId, visitId, page) {
  return readOnly(files.zaizai, (db) => {
    if (!db.prepare('SELECT 1 FROM room_visits WHERE id = ? AND user_id = ?').get(visitId, userId)) return null;
    const rows = db.prepare(
      'SELECT ' + MATCH_FIELDS + ' FROM match_results WHERE visit_id = ? AND user_id = ? ' +
      'ORDER BY ended_at DESC, rowid DESC LIMIT ? OFFSET ?'
    ).all(visitId, userId, VISIT_PAGE_SIZE + 1, page * VISIT_PAGE_SIZE);
    return { matches: rows.slice(0, VISIT_PAGE_SIZE).map(readMatch), hasMore: rows.length > VISIT_PAGE_SIZE };
  });
}

module.exports = { configuredProfileFiles, gameProfiles, zaizaiVisit };
