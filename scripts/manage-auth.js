const path = require('node:path');
const fs = require('node:fs');
const { backup, DatabaseSync } = require('node:sqlite');
const { openAccountStore } = require('../src/account-store');
const { token, digest } = require('../src/account-security');
const { GAME_NAMES } = require('../src/accounts');
const { configuredProfileFiles } = require('../src/game-profiles');
const { zaizaiMigrationReview } = require('../src/game-rating');

async function snapshot(filename, output) {
  if (!output) throw new Error('Specify a new backup destination.');
  const destination = path.resolve(output);
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    fs.closeSync(fs.openSync(destination, 'wx', 0o600));
    try {
      await backup(db, destination);
    } catch (error) {
      fs.unlinkSync(destination);
      throw error;
    }
    console.log(`Backup saved to ${destination}`);
  } finally { db.close(); }
}

async function main() {
  const [command, id, callback, label] = process.argv.slice(2);
  const filename = process.env.AUTH_DB_FILE || path.join(path.dirname(process.env.DATA_FILE || path.resolve('data/reactions.json')), 'accounts.sqlite');
  if (command === 'backup') return snapshot(filename, id);
  if (command === 'backup:profile') {
    if (id !== 'zaizai' && id !== 'bigarm') throw new Error('Usage: auth:manage backup:profile zaizai|bigarm DESTINATION');
    return snapshot(configuredProfileFiles()[id], callback);
  }
  if (command === 'zaizai:check') {
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      const version = db.prepare('PRAGMA user_version').get().user_version;
      const review = version === 2 ? { status: 'ready' } : { status: 'pending', ...zaizaiMigrationReview(db) };
      if (review.nonzeroResults || review.unexpectedProfiles) {
        review.status = 'blocked';
        process.exitCode = 1;
      }
      console.log(JSON.stringify(review, null, 2));
    } finally { db.close(); }
    return;
  }
  const store = openAccountStore(filename);
  try {
    if (command === 'clients') {
      console.table(store.all('SELECT id, name, redirect_uri, enabled FROM clients ORDER BY id'));
      return;
    }
    if (!id || !/^[a-z][a-z0-9_-]{1,31}$/.test(id)) throw new Error('A valid game ID is required.');
    if (command === 'client:disable') {
      const changed = store.transaction(() => {
        const result = store.run('UPDATE clients SET enabled = 0 WHERE id = ?', id);
        store.run('DELETE FROM grants WHERE client_id = ?', id);
        store.run('DELETE FROM codes WHERE client_id = ?', id);
        return result.changes;
      });
      if (!changed) throw new Error('Client not found.');
      console.log(`Disabled ${id}`);
      return;
    }
    if (command !== 'client:add' && command !== 'client:rotate') {
      throw new Error('Commands: clients, client:add ID CALLBACK [NAME], client:rotate ID, client:disable ID, backup FILE, backup:profile ID FILE, zaizai:check');
    }
    const existing = store.get('SELECT * FROM clients WHERE id = ?', id);
    if (command === 'client:add' && existing) throw new Error('Client already exists. Use client:rotate to rotate its secret.');
    if (command === 'client:rotate' && !existing) throw new Error('Client not found.');
    if (!callback && !existing) throw new Error('A callback URL is required.');
    const redirect = new URL(callback || existing.redirect_uri);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname);
    if ((redirect.protocol !== 'https:' && !(local && redirect.protocol === 'http:')) ||
      redirect.username || redirect.password || redirect.search || redirect.hash) {
      throw new Error('Callback must use HTTPS (HTTP allowed on localhost), without credentials, query or fragment.');
    }
    const secret = token();
    const name = label || existing?.name || GAME_NAMES[id] || id;
    if (name.length > 60) throw new Error('Client name is too long.');
    store.transaction(() => {
      store.run(`INSERT INTO clients (id, name, secret_hash, redirect_uri, enabled) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, secret_hash = excluded.secret_hash,
        redirect_uri = excluded.redirect_uri, enabled = 1`, id, name, digest(secret), redirect.href);
      store.run('DELETE FROM grants WHERE client_id = ?', id);
      store.run('DELETE FROM codes WHERE client_id = ?', id);
    });
    // The administrator must save this once in the corresponding game's backend environment.
    console.log(JSON.stringify({ client_id: id, client_secret: secret, redirect_uri: redirect.href }, null, 2));
  } finally {
    store.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
