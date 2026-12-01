const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { migrateZaizaiLadder } = require('./game-rating');

function openAccountStore(filename) {
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  if (db.prepare('PRAGMA user_version').get().user_version > 2) {
    db.close();
    throw new Error('Account database schema is newer than this server version');
  }
  fs.chmodSync(filename, 0o600);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL, username_key TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, secret_hash TEXT NOT NULL,
      redirect_uri TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS codes (
      hash TEXT PRIMARY KEY, session_hash TEXT NOT NULL REFERENCES sessions(hash) ON DELETE CASCADE,
      client_id TEXT NOT NULL REFERENCES clients(id), redirect_uri TEXT NOT NULL,
      challenge TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS grants (
      id TEXT PRIMARY KEY, session_hash TEXT NOT NULL REFERENCES sessions(hash) ON DELETE CASCADE,
      client_id TEXT NOT NULL REFERENCES clients(id)
    );
    CREATE INDEX IF NOT EXISTS grants_session ON grants(session_hash);
    CREATE TABLE IF NOT EXISTS access_tokens (
      hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS refresh_tokens (
      hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS access_grant ON access_tokens(grant_id);
    CREATE INDEX IF NOT EXISTS refresh_grant ON refresh_tokens(grant_id);
    CREATE INDEX IF NOT EXISTS codes_session ON codes(session_hash);
    CREATE TABLE IF NOT EXISTS profiles (
      user_id TEXT NOT NULL REFERENCES users(id), game_id TEXT NOT NULL REFERENCES clients(id),
      season TEXT NOT NULL, rating INTEGER NOT NULL DEFAULT 1000,
      played INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, game_id, season)
    );
    CREATE TABLE IF NOT EXISTS matches (
      game_id TEXT NOT NULL REFERENCES clients(id), match_id TEXT NOT NULL,
      season TEXT NOT NULL, payload_hash TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (game_id, match_id)
    );
    CREATE TABLE IF NOT EXISTS results (
      game_id TEXT NOT NULL, match_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
      outcome TEXT NOT NULL, rating_delta INTEGER NOT NULL, rating_after INTEGER NOT NULL,
      details TEXT NOT NULL,
      PRIMARY KEY (game_id, match_id, user_id),
      FOREIGN KEY (game_id, match_id) REFERENCES matches(game_id, match_id)
    );
    CREATE INDEX IF NOT EXISTS results_user ON results(user_id);
    CREATE INDEX IF NOT EXISTS leaderboard ON profiles(game_id, season, rating DESC);
    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY, started_at INTEGER NOT NULL, count INTEGER NOT NULL
    );
  `);
  const zaizaiLadderReady = migrateZaizaiLadder(db);

  let lastCleanup = 0;
  return {
    db,
    zaizaiLadderReady,
    get(sql, ...parameters) { return db.prepare(sql).get(...parameters); },
    all(sql, ...parameters) { return db.prepare(sql).all(...parameters); },
    run(sql, ...parameters) { return db.prepare(sql).run(...parameters); },
    transaction(operation) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = operation();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    cleanup(now) {
      if (now - lastCleanup < 60_000) return;
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
      db.prepare('DELETE FROM codes WHERE expires_at <= ?').run(now);
      db.prepare('DELETE FROM access_tokens WHERE expires_at <= ?').run(now);
      db.prepare('DELETE FROM refresh_tokens WHERE expires_at <= ?').run(now);
      db.exec('DELETE FROM grants WHERE id NOT IN (SELECT grant_id FROM refresh_tokens)');
      db.prepare('DELETE FROM rate_limits WHERE started_at < ?').run(now - 86_400_000);
      lastCleanup = now;
    },
    close() { db.close(); }
  };
}

module.exports = { openAccountStore };
