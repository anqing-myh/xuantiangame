const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { createServer } = require('../src/server');
const { openAccountStore } = require('../src/account-store');
const { digest } = require('../src/account-security');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const vm = require('node:vm');
const runFile = promisify(execFile);

const ORIGIN = 'http://account.test';
const PASSWORD = 'test-password-一二三';
const SECRET = 'test-backend-secret-at-least-32-characters';
const CALLBACK = 'https://bigarm.xuantiangame.com/auth/callback';

async function withAccounts(run, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'xuantian-auth-'));
  const filename = path.join(directory, 'accounts.sqlite');
  const store = openAccountStore(filename);
  for (const id of ['bigarm', 'zaizai', 'siege']) {
    store.run('INSERT INTO clients VALUES (?, ?, ?, ?, 1)', id, id, digest(SECRET), `https://${id}.xuantiangame.com/auth/callback`);
  }
  let clock = Date.now();
  let server;
  let base;
  async function start() {
    server = createServer({ dataFile: path.join(directory, 'reactions.json'), accountOptions: {
      filename, origin: ORIGIN, now: () => clock, production: false, trustProxy: false, profileFiles: {}, ...options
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

test('Siege account profile scopes records, totals and recent matches to the signed-in player and alltime', async () => {
  await withAccounts(async ({ browser, backend, advance }) => {
    const first = browser(), second = browser();
    const { user: a } = await first.register('围城甲');
    const { user: b } = await second.register('围城乙');
    const post = (body, game = 'siege') => backend('/api/game/' + game + '/matches', body, game);
    const profile = async (viewer, query = '') => {
      const response = await viewer.request('/api/auth/account' + query);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return (await response.json()).siegeProfile;
    };
    assert.equal((await browser().request('/api/auth/account')).status, 401);
    const empty = await profile(first);
    assert.equal(empty.ladder, 1200);
    assert.deepEqual(empty.groups.map(({ games, winRate, averageAreaDiff, areaGames, recent }) =>
      [games, winRate, averageAreaDiff, areaGames, recent]), Array.from({ length: 3 }, () => [0, null, null, 0, []]));

    const baseTime = Date.now();
    for (const group of ['expert', 'tongxuan', 'p2p']) {
      const mode = group === 'p2p' ? 'p2p' : 'pve';
      for (let i = 0; i < 22; i += 1) {
        const result = await post({ matchId: `${group}-${String(i).padStart(2, '0')}`, players: [{
          userId: a.id, outcome: ['win', 'loss', 'draw'][i % 3], ratingDelta: 0,
          details: { mode, difficulty: mode === 'p2p' ? null : group, playedAt: baseTime + Math.min(i, 20),
            selfArea: i, opponentArea: 14, side: 1, finishReason: i === 0 ? 'resign' : i === 1 ? 'timeout' : null }
        }] });
        assert.equal(result.status, 201);
        assert.equal((await result.json()).players[0].ratingAfter, 1200);
      }
    }

    // Missing playedAt falls back to ingestion time; missing area stays unknown.
    advance(10_000);
    const old = await post({ matchId: 'old-expert', players: [{ userId: a.id, outcome: 'draw', ratingDelta: 0,
      details: { mode: 'pve', difficulty: 'expert', selfArea: 0 } }] });
    assert.equal(old.status, 201);
    const pairing = await post({ matchId: 'shared-room', players: [
      { userId: a.id, outcome: 'win', ratingDelta: 10, details: { mode: 'p2p', difficulty: null, playedAt: baseTime + 40, selfArea: 25, opponentArea: 9, side: 1 } },
      { userId: b.id, outcome: 'loss', ratingDelta: -10, details: { mode: 'p2p', difficulty: null, playedAt: baseTime + 40, selfArea: 9, opponentArea: 25, side: 0 } }
    ] });
    assert.equal(pairing.status, 201);
    const sample = { userId: a.id, outcome: 'win', ratingDelta: 0,
      details: { mode: 'pve', difficulty: 'expert', selfArea: 100, opponentArea: 0 } };
    assert.equal((await post({ matchId: 'other-season', season: 'test', players: [sample] })).status, 201);
    assert.equal((await post({ matchId: 'other-game', players: [sample] }, 'bigarm')).status, 201);
    assert.equal((await post({ matchId: 'unknown-mode', players: [{ ...sample, details: { mode: 'replay' } }] })).status, 201);

    const own = await profile(first, '?userId=' + b.id);
    assert.equal(own.ladder, 1200);
    assert.deepEqual(own.groups.map(({ id, games, wins, losses, draws, winRate, recent }) =>
      [id, games, wins, losses, draws, winRate, recent.length]), [
      ['expert', 23, 8, 7, 8, 8 / 23, 20],
      ['tongxuan', 22, 8, 7, 7, 8 / 22, 20],
      ['p2p', 23, 9, 7, 7, 9 / 23, 20]
    ]);
    const [expert, tongxuan, online] = own.groups;
    assert.deepEqual(own.groups.map(({ averageAreaDiff, areaGames }) => [averageAreaDiff, areaGames]),
      [[-3.5, 22], [-3.5, 22], [-61 / 23, 23]]);
    assert.ok(expert.recent[0].playedAt > baseTime + 40);
    assert.deepEqual(expert.recent[0], { outcome: 'draw', playedAt: expert.recent[0].playedAt, ratingDelta: 0, selfArea: 0, opponentArea: null });
    assert.deepEqual(tongxuan.recent.map((row) => row.selfArea), Array.from({ length: 20 }, (_, i) => 21 - i));
    assert.deepEqual(online.recent[0], { outcome: 'win', playedAt: baseTime + 40, ratingDelta: 10, selfArea: 25, opponentArea: 9 });
    const opponent = await profile(second, '?userId=' + a.id);
    assert.deepEqual(opponent.groups.map((group) => group.games), [0, 0, 1]);
    assert.equal(opponent.groups[2].averageAreaDiff, -16);
    assert.deepEqual(opponent.groups[2].recent, [
      { outcome: 'loss', playedAt: baseTime + 40, ratingDelta: -10, selfArea: 9, opponentArea: 25 }
    ]);

    // A ranked result can have zero delta or no areas. The most recently played
    // ranked result supplies the rating even when an older match arrives later.
    for (const [matchId, playedAt, ratingAfter, finishReason] of [
      ['rated-disconnect', baseTime + 60, 0, 'disconnect'],
      ['rated-older', baseTime + 50, 1210, 'timeout']
    ]) {
      const result = await post({ matchId, players: [{ userId: b.id, outcome: 'loss', ratingDelta: 0,
        details: { mode: 'p2p', difficulty: null, ranked: true, playedAt, ratingAfter, finishReason,
          selfArea: 10, opponentArea: 10 } }] });
      assert.equal(result.status, 201);
    }
    const rated = await profile(second);
    assert.equal(rated.ladder, 0);
    assert.equal(rated.groups[2].games, 3);
    assert.equal(rated.groups[2].areaGames, 2);
    assert.equal(rated.groups[2].averageAreaDiff, -8);
    assert.equal((await profile(first)).ladder, 1200);
  });
});

test('Siege match rendering keeps the player area first, colors the larger area and formats rating changes', async () => {
  class Element {
    constructor() { this.children = []; }
    append(...children) { this.children.push(...children); }
  }
  const context = vm.createContext({
    document: { querySelector: () => null, createElement: () => new Element() },
    location: { search: '' }, URLSearchParams, fetch: () => new Promise(() => {})
  });
  const script = await fs.readFile(path.join(__dirname, '../public/account.js'), 'utf8');
  vm.runInContext(script, context);
  const render = (outcome, ratingDelta, selfArea, opponentArea) =>
    context.siegeMatch({ playedAt: 0, outcome, ratingDelta, selfArea, opponentArea }).children;
  for (const [outcome, delta, self, opponent, display, label, colors] of [
    ['win', 12, 25, 9, '+12', '胜', ['game-win', 'game-loss']],
    ['loss', -12, 9, 25, '-12', '负', ['game-loss', 'game-win']],
    ['draw', 0, 0, 0, '0', '平', [undefined, undefined]]
  ]) {
    const [, result, score, area] = render(outcome, delta, self, opponent);
    assert.equal(result.textContent, label);
    assert.equal(score.textContent, '分数变化：' + display);
    assert.deepEqual(area.children.map((child) => typeof child === 'string' ? child : [child.textContent, child.className]),
      [[String(self), colors[0]], '：', [String(opponent), colors[1]]]);
  }
  assert.deepEqual(render('draw', 0, null, 9)[3].children, ['—']);
  assert.deepEqual(render('draw', 0, 9, null)[3].children, ['—']);
});

function gameFixture(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE login_days (user_id TEXT, day TEXT, PRIMARY KEY (user_id, day));
    CREATE TABLE room_visits (id TEXT PRIMARY KEY, user_id TEXT, room_id TEXT, room_name TEXT,
      entered_at INTEGER, exited_at INTEGER, interrupted INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE match_results (user_id TEXT, match_id TEXT, mode TEXT, visit_id TEXT, room_name TEXT,
      game_number INTEGER, rounds INTEGER, outcome TEXT, winner_name TEXT, ended_at INTEGER, participants TEXT,
      PRIMARY KEY (user_id, match_id));
  `);
  return db;
}

test('account uses the signed-in UUID for live game stats, keeps central history separate and scopes paged room details', async () => {
  const profileFiles = {};
  await withAccounts(async ({ browser, backend, filename }) => {
    const player = browser();
    const other = browser();
    const { user } = await player.register('第一玩家');
    const { user: stranger } = await other.register('第二玩家');
    const visitId = randomUUID();
    const otherVisit = randomUUID();
    profileFiles.zaizai = path.join(path.dirname(filename), 'zaizai.sqlite');
    profileFiles.bigarm = path.join(path.dirname(filename), 'bigarm.sqlite');
    const zaizai = gameFixture(profileFiles.zaizai);
    const bigarm = gameFixture(profileFiles.bigarm);
    try {
      const day = zaizai.prepare('INSERT INTO login_days VALUES (?, ?)');
      zaizai.exec(`
        CREATE TABLE achievements (user_id TEXT NOT NULL, achievement_id TEXT NOT NULL, unlocked_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, achievement_id));
      `);
      const earn = zaizai.prepare('INSERT INTO achievements VALUES (?, ?, ?)');
      earn.run(user.id, 'first-achievement', 20);
      earn.run(user.id, 'second-achievement', 21);
      const withoutAchievements = await (await other.request('/api/auth/account')).json();
      assert.equal(withoutAchievements.gameProfiles[0].achievementCount, 0);
      earn.run(stranger.id, 'first-achievement', 22);
      day.run(user.id, '2026-12-01');
      day.run(user.id, '2026-12-02');
      day.run(stranger.id, '2026-12-01');
      const visit = zaizai.prepare('INSERT INTO room_visits VALUES (?, ?, ?, ?, ?, ?, ?)');
      visit.run(visitId, user.id, 'room', '自己的房间', 10, 90, 0);
      visit.run(otherVisit, stranger.id, 'private', '其他房间', 11, null, 0);
      const match = zaizai.prepare("INSERT INTO match_results VALUES (?, ?, ?, ?, ?, ?, 8, ?, ?, ?, ?)");
      for (let i = 1; i <= 31; i++) match.run(user.id, 'small-' + i, 'room', visitId,
        '自己的房间', i, i === 1 ? 'loss' : i === 2 ? 'draw' : 'win', null, 20 + i, '[{"name":"玩家","hp":2}]');
      match.run(stranger.id, 'private', 'room', visitId, '其他房间', 32, 'win', null, 99, '[]');
      match.run(user.id, 'other-mode', 'matching', null, '匹配', 1, 'win', null, 99, '[]');
      bigarm.prepare('INSERT INTO login_days VALUES (?, ?)').run(user.id, '2026-12-01');
      bigarm.prepare("INSERT INTO match_results VALUES (?, ?, 'room', NULL, ?, 1, 8, 'win', ?, 55, '[]')")
        .run(user.id, 'same-match', '大臂房间', '第一玩家');
    } finally {
      zaizai.close();
      bigarm.close();
    }

    const legacy = await backend('/api/game/bigarm/matches', {
      matchId: 'same-match', players: [{ userId: user.id, outcome: 'win', ratingDelta: 25 }]
    });
    assert.equal(legacy.status, 201);
    const response = await player.request('/api/auth/account?userId=' + stranger.id);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const account = await response.json();
    const [zaizaiProfile, bigarmProfile] = account.gameProfiles;
    assert.equal(zaizaiProfile.achievementCount, 2);
    assert.equal(Object.hasOwn(zaizaiProfile, 'achievements'), false);
    assert.equal(Object.hasOwn(bigarmProfile, 'achievementCount'), false);
    assert.equal(zaizaiProfile.loginDays, 2);
    assert.deepEqual(zaizaiProfile.modes, [
      { id: 'room', name: '好友房间', available: true, mode: 'room', games: 31, wins: 29, losses: 1, draws: 1 },
      { id: 'matching', name: '匹配', available: false, mode: 'matching', games: 1, wins: 1, losses: 0, draws: 0 }
    ]);
    assert.deepEqual(zaizaiProfile.visits, [
      { id: visitId, roomName: '自己的房间', enteredAt: 10, exitedAt: 90, interrupted: 0, games: 31, wins: 29, losses: 1, draws: 1 }
    ]);
    assert.equal(bigarmProfile.loginDays, 1);
    assert.equal(bigarmProfile.matches[0].id, 'same-match');
    assert.equal(bigarmProfile.modes[0].games, 1);
    assert.equal(account.matches[0].match_id, 'same-match');
    assert.equal(account.profiles[0].rating, 1025);

    const detail = '/api/auth/account/zaizai/visits/' + visitId;
    assert.equal((await browser().request(detail)).status, 401);
    assert.equal((await other.request(detail + '?userId=' + user.id)).status, 404);
    assert.equal((await player.request(detail + '?page=-1')).status, 400);
    const first = await (await player.request(detail)).json();
    assert.deepEqual(first.matches.map((entry) => entry.gameNumber), Array.from({ length: 30 }, (_, i) => 31 - i));
    assert.deepEqual(first.matches[0].participants, [{ name: '玩家', hp: 2 }]);
    assert.equal(first.hasMore, true);
    const second = await (await player.request(detail + '?page=1')).json();
    assert.deepEqual(second.matches.map((entry) => entry.gameNumber), [1]);
    assert.equal(second.hasMore, false);

    const oldSchema = new DatabaseSync(profileFiles.zaizai);
    try { oldSchema.exec('DROP TABLE achievements'); } finally { oldSchema.close(); }
    const oldAccount = await (await player.request('/api/auth/account')).json();
    assert.deepEqual(oldAccount.gameProfiles[0], { ...zaizaiProfile, achievementCount: null });

    profileFiles.zaizai = path.join(path.dirname(filename), 'missing.sqlite');
    const partial = await (await player.request('/api/auth/account')).json();
    assert.deepEqual(partial.gameProfiles[0], { id: 'zaizai', name: '仔仔', available: false, ladder: 1200, ladderRank: null });
    assert.deepEqual(partial.gameProfiles[1], bigarmProfile);
    assert.deepEqual(partial.matches, account.matches);
    assert.equal((await player.request(detail)).status, 503);
    await assert.rejects(fs.stat(profileFiles.zaizai), { code: 'ENOENT' });
  }, { profileFiles });
});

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
    assert.deepEqual(leaderboard, { season: '2026-s1', players: [
      { userId: first.user.id, username: first.user.username, rating: 1025, played: 1, wins: 1, losses: 0, draws: 0 },
      { userId: second.user.id, username: second.user.username, rating: 975, played: 1, wins: 0, losses: 1, draws: 0 }
    ] });
    const empty = await (await backend('/api/game/zaizai/leaderboard', undefined, 'zaizai')).json();
    assert.deepEqual(empty.players, []);
    const account = await (await player.request('/api/auth/account')).json();
    assert.equal(account.matches.length, 1);
    assert.equal(account.matches[0].user_id, first.user.id);
    assert.equal(account.profiles[0].rating, 1025);
    assert.equal((await browser().request('/api/auth/account')).status, 401);
  });
});

test('Zaizai alltime uses 1200 throughout and preserves idempotency, other seasons and games', async () => {
  await withAccounts(async ({ browser, backend, store }) => {
    const a = browser(), b = browser();
    const { user: first } = await a.register('天梯甲');
    const { user: second } = await b.register('天梯乙');
    const call = (route, body) => backend('/api/game/zaizai/' + route, body, 'zaizai');
    const profile = async (viewer, query = '') => {
      const response = await viewer.request('/api/auth/account' + query);
      assert.equal(response.status, 200);
      return (await response.json()).gameProfiles[0];
    };
    const check = async (browser, user, rating, seasons, rank) => {
      const player = await call('players/' + user.id);
      assert.equal(player.status, 200);
      assert.deepEqual(await player.json(), { initialRating: 1200, user: { id: user.id }, seasons });
      const game = await profile(browser);
      assert.equal(game.ladder, rating);
      assert.equal(game.ladderRank, rank);
    };
    const board = 'leaderboard?season=alltime';
    await check(a, first, 1200, [], null);
    assert.equal(store.get('SELECT COUNT(*) AS count FROM profiles').count, 0);
    assert.equal((await call('players/' + randomUUID())).status, 404);
    assert.deepEqual(await (await call(board)).json(), { initialRating: 1200, season: 'alltime', players: [] });
    const zero = { matchId: 'zero', players: [{ userId: first.id, outcome: 'draw', ratingDelta: 0 }] };
    const firstPost = await call('matches', zero);
    assert.equal(firstPost.status, 201);
    assert.equal((await firstPost.json()).players[0].ratingAfter, 1200);
    assert.deepEqual(await (await call(board)).json(), { initialRating: 1200, season: 'alltime', players: [
      { userId: first.id, username: first.username, rating: 1200, games: 1, wins: 0 }
    ] });
    await check(a, first, 1200, [{ season: 'alltime', rating: 1200 }], 1);
    const match = { matchId: 'rated', players: [
      { userId: first.id, outcome: 'win', ratingDelta: 16 },
      { userId: second.id, outcome: 'loss', ratingDelta: -16 }
    ] };
    const rated = await call('matches', match);
    assert.equal(rated.status, 201);
    const result = await rated.json();
    const retry = await call('matches', match);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { ...result, duplicate: true });
    assert.equal((await call('matches', { ...match, players: zero.players })).status, 409);
    await check(a, first, 1216, [{ season: 'alltime', rating: 1216 }], 1);
    await check(b, second, 1184, [{ season: 'alltime', rating: 1184 }], 2);
    assert.deepEqual(await (await call(board)).json(), { initialRating: 1200, season: 'alltime', players: [
      { userId: first.id, username: first.username, rating: 1216, games: 2, wins: 1 },
      { userId: second.id, username: second.username, rating: 1184, games: 1, wins: 0 }
    ] });
    for (const matchId of ['zero-win-1', 'zero-win-2']) {
      const response = await call('matches', { matchId, players: [{ userId: second.id, outcome: 'win', ratingDelta: 0 }] });
      assert.equal(response.status, 201);
    }
    // More games and wins cannot outrank a higher rating.
    assert.deepEqual(await (await call(board)).json(), { initialRating: 1200, season: 'alltime', players: [
      { userId: first.id, username: first.username, rating: 1216, games: 2, wins: 1 },
      { userId: second.id, username: second.username, rating: 1184, games: 3, wins: 2 }
    ] });
    const otherSeason = await call('matches', { ...zero, matchId: 'season', season: 's1' });
    const otherGame = await backend('/api/game/bigarm/matches', zero);
    assert.equal((await otherSeason.json()).players[0].ratingAfter, 1000);
    assert.equal((await otherGame.json()).players[0].ratingAfter, 1000);
    assert.deepEqual(await (await call('leaderboard?season=s1')).json(), { season: 's1', players: [
      { userId: first.id, username: first.username, rating: 1000, played: 1, wins: 0, losses: 0, draws: 1 }
    ] });
    for (const [id, delta] of [['lower', -1000], ['floor', -1000]]) {
      const res = await call('matches', { matchId: id, players: [{ userId: second.id, outcome: 'loss', ratingDelta: delta }] });
      const [row] = (await res.json()).players;
      assert.equal(row.ratingAfter, id === 'lower' ? 184 : 0);
      assert.equal(row.ratingDelta, id === 'lower' ? -1000 : -184);
    }
    assert.equal((await (await b.request('/api/auth/account')).json()).gameProfiles[0].ladder, 0);

    store.transaction(() => {
      for (let index = 0; index < 101; index += 1) {
        const id = randomUUID();
        store.run("INSERT INTO users VALUES (?, ?, ?, '', '', 0)", id, '榜单玩家' + index, 'board-' + index);
        store.run("INSERT INTO profiles (user_id, game_id, season, rating) VALUES (?, 'zaizai', 'alltime', ?)", id, 100 + index);
      }
    });
    const ranked = (await (await call(board)).json()).players;
    assert.equal(ranked.length, 100);
    assert.equal(ranked[0].userId, first.id);
    assert.deepEqual(ranked.slice(1).map((row) => row.rating), Array.from({ length: 99 }, (_, index) => 200 - index));
    const unranked = await profile(b, '?userId=' + first.id);
    assert.equal(unranked.ladder, 0);
    assert.equal(unranked.ladderRank, null);

    const entry = await call('matches', { matchId: 'rank-cutoff', players: [{ userId: second.id, outcome: 'win', ratingDelta: 102 }] });
    assert.equal(entry.status, 201);
    const last = (await (await call(board)).json()).players.at(-1);
    assert.equal(last.userId, second.id); // More games break the tie at 102 points.
    await check(b, second, last.rating, [{ season: 'alltime', rating: 102 }], 100);
  });
});

for (const delta of [0, 25]) {
  test(`Zaizai migration ${delta ? 'blocks on historical nonzero changes' : 'upgrades only zero-only alltime profiles once'}`, async () => {
    await withAccounts(async ({ browser, backend, store, filename, restart }) => {
      const player = browser();
      const { user } = await player.register();
      store.transaction(() => {
        store.db.exec('PRAGMA user_version = 1');
        for (const [game, season, change] of [['zaizai', 'alltime', delta], ['zaizai', 'old', 30], ['bigarm', 'alltime', 40]]) {
          store.run('INSERT INTO profiles VALUES (?, ?, ?, ?, 1, 1, 0, 0)', user.id, game, season, 1000 + change);
          store.run('INSERT INTO matches VALUES (?, ?, ?, ?, ?)', game, season, season, 'old-hash', 100);
          store.run("INSERT INTO results VALUES (?, ?, ?, 'win', ?, ?, '{}')", game, season, user.id, change, 1000 + change);
        }
      });
      const cli = path.resolve(__dirname, '../scripts/manage-auth.js');
      const options = { env: { ...process.env, AUTH_DB_FILE: filename } };
      if (delta) {
        await assert.rejects(runFile(process.execPath, [cli, 'zaizai:check'], options), (error) => {
          assert.equal(JSON.parse(error.stdout).status, 'blocked');
          return error.code === 1;
        });
      } else {
        const check = await runFile(process.execPath, [cli, 'zaizai:check'], options);
        assert.deepEqual(JSON.parse(check.stdout), { status: 'pending', nonzeroResults: 0, unexpectedProfiles: 0 });
      }
      assert.equal(store.get('PRAGMA user_version').user_version, 1);
      await restart();
      const call = (route, body) => backend('/api/game/zaizai/' + route, body, 'zaizai');
      const account = await (await player.request('/api/auth/account')).json();
      assert.equal(account.gameProfiles[0].ladder, delta ? null : 1200);
      assert.equal(account.gameProfiles[0].ladderRank, delta ? null : 1);
      assert.equal((await call('players/' + user.id)).status, delta ? 503 : 200);
      assert.equal((await call('leaderboard')).status, delta ? 503 : 200);
      assert.equal((await backend('/api/game/bigarm/leaderboard')).status, 200);
      const current = () => store.get("SELECT rating, played, wins FROM profiles WHERE game_id = 'zaizai' AND season = 'alltime'");
      assert.deepEqual(current(), { __proto__: null, rating: delta ? 1025 : 1200, played: 1, wins: 1 });
      assert.equal(store.get("SELECT rating FROM profiles WHERE game_id = 'zaizai' AND season = 'old'").rating, 1030);
      assert.equal(store.get("SELECT rating FROM profiles WHERE game_id = 'bigarm'").rating, 1040);
      assert.equal(store.get("SELECT rating_after FROM results WHERE game_id = 'zaizai' AND match_id = 'alltime'").rating_after, 1000 + delta);
      const next = { matchId: 'next', players: [{ userId: user.id, outcome: 'win', ratingDelta: 8 }] };
      assert.equal((await call('matches', next)).status, delta ? 503 : 201);
      if (delta) {
        next.players[0].ratingDelta = 0;
        assert.equal((await call('matches', next)).status, 201);
      }
      await restart();
      assert.equal(current().rating, delta ? 1025 : 1208);
      assert.equal(store.get('PRAGMA user_version').user_version, delta ? 1 : 2);
    });
  });
}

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
    for (const [game, variable] of [['zaizai', 'ZAIZAI_PROFILE_DB_FILE'], ['bigarm', 'BIGARM_PROFILE_DB_FILE']]) {
      const source = path.join(path.dirname(filename), game + '.sqlite');
      const copy = path.join(path.dirname(filename), game + '.sqlite.backup');
      const profiles = gameFixture(source);
      try {
        profiles.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
        profiles.prepare('INSERT INTO login_days VALUES (?, ?)').run(user.user.id, '2026-12-01');
        const gameOptions = { env: { ...options.env, [variable]: source } };
        await runFile(process.execPath, [script, 'backup:profile', game, copy], gameOptions);
        const saved = new DatabaseSync(copy, { readOnly: true });
        try {
          assert.equal(saved.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
          assert.equal(saved.prepare('SELECT user_id FROM login_days').get().user_id, user.user.id);
        } finally { saved.close(); }
        await assert.rejects(runFile(process.execPath, [script, 'backup:profile', game, source], gameOptions), { code: 1 });
      } finally { profiles.close(); }
    }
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
