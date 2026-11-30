const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomBytes } = require('node:crypto');
const { createServer } = require('../src/server');
const { openAccountStore } = require('../src/account-store');
const { digest } = require('../src/account-security');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const runFile = promisify(execFile);

const ORIGIN = 'http://account.test';
const PASSWORD = 'test-password-一二三';
const SECRET = 'test-backend-secret-at-least-32-characters';
const CALLBACK = 'https://bigarm.xuantiangame.com/auth/callback';

async function withAccounts(run, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'xuantian-auth-'));
  const filename = path.join(directory, 'accounts.sqlite');
  const store = openAccountStore(filename);
  for (const id of ['bigarm', 'zaizai']) {
    store.run('INSERT INTO clients VALUES (?, ?, ?, ?, 1)', id, id, digest(SECRET), `https://${id}.xuantiangame.com/auth/callback`);
  }
  let clock = Date.now();
  let server;
  let base;
  async function start() {
    server = createServer({ dataFile: path.join(directory, 'reactions.json'), accountOptions: {
      filename, origin: ORIGIN, now: () => clock, production: false, trustProxy: false, ...options
    } });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  function browser() {
    const cookies = new Map();
    let csrf;
    async function request(route, body, extraHeaders = {}) {
      const response = await fetch(base + route, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
        headers: { Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
          ...(body === undefined ? {} : { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf || '' }),
          ...extraHeaders },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      for (const item of response.headers.getSetCookie()) {
        const pair = item.split(';')[0];
        const split = pair.indexOf('=');
        cookies.set(pair.slice(0, split), pair.slice(split + 1));
      }
      return response;
    }
    return {
      request,
      async init() {
        const response = await request('/api/auth/session');
        const data = await response.json();
        csrf = data.csrfToken;
        return data;
      },
      async register(name = '玄灵玩家') {
        await this.init();
        const response = await request('/api/auth/register', { username: name, password: PASSWORD });
        assert.equal(response.status, 201, await response.clone().text());
        return response.json();
      }
    };
  }
  function backend(route, body, client = 'bigarm') {
    return fetch(base + route, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${client}:${SECRET}`).toString('base64')}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
  }
  async function grant(userBrowser) {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(24).toString('base64url');
    const parameters = new URLSearchParams({ client_id: 'bigarm', redirect_uri: CALLBACK, response_type: 'code',
      state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    const response = await userBrowser.request(`/authorize?${parameters}`);
    assert.equal(response.status, 302);
    const callback = new URL(response.headers.get('location'));
    assert.equal(callback.searchParams.get('state'), state);
    const body = { code: callback.searchParams.get('code'), code_verifier: verifier, redirect_uri: CALLBACK };
    const tokenResponse = await backend('/api/sso/token', body);
    assert.equal(tokenResponse.status, 200, await tokenResponse.clone().text());
    return { tokens: await tokenResponse.json(), body, parameters };
  }
  async function userInfo(accessToken) {
    return fetch(`${base}/api/sso/user`, { headers: { Authorization: `Bearer ${accessToken}` } });
  }
  await start();
  try {
    await run({ browser, backend, store, grant, userInfo, filename,
      advance(ms) { clock += ms; },
      async restart() { await stop(); await start(); }
    });
  } finally {
    await stop();
    store.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('Chinese registration hashes credentials, persists login across restarts and rejects normalized duplicate names', async () => {
  await withAccounts(async ({ browser, store, restart }) => {
    const first = browser();
    const registered = await first.register('玄灵Player');
    assert.match(registered.recoveryCode, /^(?:[a-f0-9]{8}-){4}[a-f0-9]{8}$/);
    const row = store.get('SELECT * FROM users WHERE id = ?', registered.user.id);
    assert.match(row.password_hash, /^scrypt-v1\$/);
    assert.notEqual(row.password_hash, PASSWORD);
    assert.equal(row.recovery_hash, digest(registered.recoveryCode));
    const duplicate = browser();
    await duplicate.init();
    const response = await duplicate.request('/api/auth/register', { username: '玄灵ＰＬＡＹＥＲ', password: PASSWORD });
    assert.equal(response.status, 409);
    await restart();
    assert.equal((await first.init()).user.id, registered.user.id);
    const login = await duplicate.request('/api/auth/login', { username: '玄灵player', password: PASSWORD });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).user.id, registered.user.id);
  });
});

test('browser writes require the matching CSRF token and exact origin, and cookies are secure and host-only', async () => {
  await withAccounts(async ({ browser }) => {
    const visitor = browser();
    const response = await visitor.request('/api/auth/session');
    const cookies = response.headers.getSetCookie().join(';');
    assert.match(cookies, /__Host-xt_csrf=/);
    assert.match(cookies, /HttpOnly/);
    assert.match(cookies, /Secure/);
    assert.doesNotMatch(cookies, /Domain=/);
    const body = { username: '玩家甲', password: PASSWORD };
    assert.equal((await visitor.request('/api/auth/register', body)).status, 403);
    await visitor.init();
    assert.equal((await visitor.request('/api/auth/register', body, { Origin: 'https://evil.xuantiangame.com' })).status, 403);
  }, { origin: 'https://www.xuantiangame.com' });
});

test('authorization validates callbacks and continuation and requires client credentials, PKCE and a one-time code', async () => {
  await withAccounts(async ({ browser, grant, backend }) => {
    const player = browser();
    await player.register();
    const { body, parameters } = await grant(player);
    assert.equal((await backend('/api/sso/token', body)).status, 400);
    parameters.set('redirect_uri', 'https://evil.test/callback');
    assert.equal((await player.request(`/authorize?${parameters}`)).status, 400);
    assert.equal((await player.request('/api/auth/continue', { continue: 'https://evil.test' })).status, 400);
    assert.equal((await player.request('/api/auth/continue', { continue: '/authorize?client_id=bigarm' })).status, 400);
    parameters.set('redirect_uri', CALLBACK);
    const response = await player.request(`/authorize?${parameters}`);
    const code = new URL(response.headers.get('location')).searchParams.get('code');
    const wrong = { ...body, code, code_verifier: 'a'.repeat(43) };
    assert.equal((await backend('/api/sso/token', wrong)).status, 400);
    assert.equal((await backend('/api/sso/token', { ...body, code }, 'zaizai')).status, 400);
    const outsider = browser();
    const pending = await outsider.request(`/authorize?${parameters}`);
    assert.ok(pending.headers.get('location').startsWith('/login?continue='));
  });
});

test('authorization codes expire and racing exchanges yield just one usable token', async () => {
  await withAccounts(async ({ browser, grant, backend, advance }) => {
    const player = browser();
    await player.register();
    const { body, parameters } = await grant(player);
    const redirect = await player.request(`/authorize?${parameters}`);
    body.code = new URL(redirect.headers.get('location')).searchParams.get('code');
    const responses = await Promise.all([backend('/api/sso/token', body), backend('/api/sso/token', body)]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 400]);
    const expired = await player.request(`/authorize?${parameters}`);
    body.code = new URL(expired.headers.get('location')).searchParams.get('code');
    advance(61_000);
    assert.equal((await backend('/api/sso/token', body)).status, 400);
  });
});

test('refresh rotates tokens, detects reuse and global logout revokes game credentials', async () => {
  await withAccounts(async ({ browser, grant, backend, userInfo }) => {
    const player = browser();
    await player.register();
    const { tokens } = await grant(player);
    assert.equal((await userInfo(tokens.access_token)).status, 200);
    const refreshed = await backend('/api/sso/refresh', { refresh_token: tokens.refresh_token });
    assert.equal(refreshed.status, 200);
    const next = await refreshed.json();
    assert.equal((await userInfo(tokens.access_token)).status, 401);
    assert.equal((await userInfo(next.access_token)).status, 200);
    assert.equal((await backend('/api/sso/refresh', { refresh_token: tokens.refresh_token })).status, 401);
    assert.equal((await userInfo(next.access_token)).status, 401);
    const fresh = await grant(player);
    await player.request('/api/auth/logout-all', {});
    assert.equal((await userInfo(fresh.tokens.access_token)).status, 401);
    assert.equal((await backend('/api/sso/refresh', { refresh_token: fresh.tokens.refresh_token })).status, 401);
  });
});

test('recovery consumes the old recovery code, revokes all sessions and issues a new code', async () => {
  await withAccounts(async ({ browser, grant, userInfo }) => {
    const player = browser();
    const registered = await player.register();
    const game = await grant(player);
    const recovered = browser();
    await recovered.init();
    const body = { username: registered.user.username, password: 'new-test-password', recoveryCode: registered.recoveryCode };
    const response = await recovered.request('/api/auth/recover', body);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.notEqual(result.recoveryCode, registered.recoveryCode);
    assert.equal((await player.init()).user, null);
    assert.equal((await userInfo(game.tokens.access_token)).status, 401);
    assert.equal((await recovered.request('/api/auth/recover', body)).status, 401);
    const login = await player.request('/api/auth/login', { username: registered.user.username, password: 'new-test-password' });
    assert.equal(login.status, 200);
  });
});

test('password changes and recovery-code rotation require a password and invalidate old recovery codes', async () => {
  await withAccounts(async ({ browser, grant, userInfo }) => {
    const player = browser();
    const registration = await player.register();
    const game = await grant(player);
    const wrong = await player.request('/api/auth/recovery-code', { currentPassword: 'wrong-password' });
    assert.equal(wrong.status, 401);
    const rotated = await player.request('/api/auth/recovery-code', { currentPassword: PASSWORD });
    assert.equal(rotated.status, 200);
    const rotation = await rotated.json();
    assert.notEqual(rotation.recoveryCode, registration.recoveryCode);
    const changed = await player.request('/api/auth/password', { currentPassword: PASSWORD, password: 'password-changed' });
    assert.equal(changed.status, 200);
    assert.ok((await player.init()).user);
    assert.equal((await userInfo(game.tokens.access_token)).status, 401);
    assert.equal((await player.request('/api/auth/recover', {
      username: registration.user.username, password: PASSWORD, recoveryCode: rotation.recoveryCode
    })).status, 401);
  });
});

test('game results are atomic, idempotent, isolated by game and season, and visible only to their account owner', async () => {
  await withAccounts(async ({ browser, backend, store }) => {
    const player = browser();
    const first = await player.register('玩家一');
    const other = browser();
    const second = await other.register('玩家二');
    const match = { matchId: 'match-001', season: '2026-s1', players: [
      { userId: first.user.id, outcome: 'win', ratingDelta: 25, details: { points: 10 } },
      { userId: second.user.id, outcome: 'loss', ratingDelta: -25 }
    ] };
    const responses = await Promise.all([backend('/api/game/bigarm/matches', match), backend('/api/game/bigarm/matches', match)]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 201]);
    const profile = store.get('SELECT * FROM profiles WHERE user_id = ?', first.user.id);
    assert.equal(profile.rating, 1025);
    assert.equal(profile.played, 1);
    assert.equal((await backend('/api/game/bigarm/matches', { ...match, season: '2026-s2' })).status, 409);
    assert.equal((await backend('/api/game/zaizai/matches', match)).status, 403);
    const bad = { matchId: 'bad-match', players: [match.players[0], { ...match.players[1], userId: '0'.repeat(36) }] };
    assert.equal((await backend('/api/game/bigarm/matches', bad)).status, 400);
    assert.equal(store.get('SELECT COUNT(*) AS count FROM matches').count, 1);
    const leaderboard = await (await backend('/api/game/bigarm/leaderboard?season=2026-s1')).json();
    assert.equal(leaderboard.players[0].userId, first.user.id);
    const empty = await (await backend('/api/game/zaizai/leaderboard', undefined, 'zaizai')).json();
    assert.deepEqual(empty.players, []);
    const account = await (await player.request('/api/auth/account')).json();
    assert.equal(account.matches.length, 1);
    assert.equal(account.matches[0].user_id, first.user.id);
    assert.equal(account.profiles[0].rating, 1025);
    assert.equal((await browser().request('/api/auth/account')).status, 401);
  });
});

test('credential throttles survive restart, and account pages have no-store and security headers', async () => {
  await withAccounts(async ({ browser, restart }) => {
    const visitor = browser();
    await visitor.init();
    for (let i = 0; i < 15; i += 1) {
      assert.equal((await visitor.request('/api/auth/login', { username: '无此用户', password: PASSWORD })).status, 401);
    }
    await restart();
    assert.equal((await visitor.request('/api/auth/login', { username: '无此用户', password: PASSWORD })).status, 429);
    for (const route of ['/login', '/register', '/recover', '/account']) {
      const page = await visitor.request(route);
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      assert.equal(page.headers.get('x-frame-options'), 'DENY');
      assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
      assert.match(await page.text(), /account\.js/);
    }
  });
});

test('CLI creates independent hashed game credentials, rotates them and produces a restorable live backup', async () => {
  await withAccounts(async ({ filename, store, browser, backend }) => {
    const player = browser();
    const user = await player.register();
    const script = path.resolve(__dirname, '../scripts/manage-auth.js');
    const options = { env: { ...process.env, AUTH_DB_FILE: filename } };
    const added = await runFile(process.execPath, [script, 'client:add', 'lastdawn', 'https://lastdawn.xuantiangame.com/auth/callback'], options);
    const client = JSON.parse(added.stdout);
    assert.equal(client.client_id, 'lastdawn');
    assert.equal(store.get('SELECT secret_hash FROM clients WHERE id = ?', 'lastdawn').secret_hash, digest(client.client_secret));
    const rotated = await runFile(process.execPath, [script, 'client:rotate', 'lastdawn'], options);
    assert.notEqual(JSON.parse(rotated.stdout).client_secret, client.client_secret);
    const destination = path.join(path.dirname(filename), 'snapshot.sqlite.backup');
    await runFile(process.execPath, [script, 'backup', destination], options);
    const snapshot = openAccountStore(destination);
    try {
      assert.equal(snapshot.get('SELECT username FROM users WHERE id = ?', user.user.id).username, user.user.username);
      assert.equal(snapshot.get('PRAGMA integrity_check').integrity_check, 'ok');
    } finally { snapshot.close(); }
    await runFile(process.execPath, [script, 'client:disable', 'bigarm'], options);
    assert.equal((await backend('/api/game/bigarm/leaderboard')).status, 401);
  });
});

test('access tokens and sessions expire and revoked game grants cannot be reused', async () => {
  await withAccounts(async ({ browser, grant, backend, userInfo, advance }) => {
    const player = browser();
    await player.register();
    const { tokens } = await grant(player);
    advance(16 * 60_000);
    assert.equal((await userInfo(tokens.access_token)).status, 401);
    const response = await backend('/api/sso/refresh', { refresh_token: tokens.refresh_token });
    assert.equal(response.status, 200);
    const refreshed = await response.json();
    assert.equal((await backend('/api/sso/revoke', { refresh_token: refreshed.refresh_token })).status, 200);
    assert.equal((await userInfo(refreshed.access_token)).status, 401);
    const second = await grant(player);
    advance(31 * 86_400_000);
    assert.equal((await player.init()).user, null);
    assert.equal((await backend('/api/sso/refresh', { refresh_token: second.tokens.refresh_token })).status, 401);
  });
});

test('production account pages redirect to the configured canonical HTTPS host', async () => {
  await withAccounts(async ({ browser }) => {
    const page = await browser().request('/register');
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), 'https://www.xuantiangame.com/register');
  }, { origin: 'https://www.xuantiangame.com', production: true });
});
