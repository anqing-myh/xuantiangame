const { randomUUID, createHash } = require('node:crypto');
const { openAccountStore } = require('./account-store');
const security = require('./account-security');
const { gameProfiles, zaizaiVisit } = require('./game-profiles');
const { initialRating } = require('./game-rating');
const { handleGameApi, leaderboardPlayers } = require('./game-records');
const { siegeProfile } = require('./siege-profile');

const DAY = 86_400_000;
const GAME_NAMES = { zaizai: '仔仔', bigarm: '大臂', lastdawn: '末日黎明' };
const PAGE_PATHS = new Set(['/login', '/register', '/recover', '/account']);
const SESSION_TTL = 30 * DAY;
const ACCESS_TTL = 15 * 60_000;

async function readJson(request) {
  const type = (request.headers['content-type'] || '').split(';')[0];
  if (type !== 'application/json') security.fail(415, '请使用 JSON 请求。');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 65_536) security.fail(413, '请求内容过长。');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { security.fail(400, '请求格式无效。'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) security.fail(400, '请求格式无效。');
  return body;
}

function send(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

function publicUser(user) {
  return { id: user.id, username: user.username, createdAt: user.created_at };
}

function createAccounts({ filename, origin, production = false, trustProxy = false, now = Date.now, profileFiles = {} }) {
  const publicOrigin = new URL(origin).origin;
  const secure = publicOrigin.startsWith('https://');
  if (production && !secure) throw new Error('PUBLIC_ORIGIN must use HTTPS in production');
  const store = openAccountStore(filename);
  const sessionCookie = secure ? '__Host-xt_session' : 'xt_dev_session';
  const csrfCookie = secure ? '__Host-xt_csrf' : 'xt_dev_csrf';
  const dummyHash = `scrypt-v1$${'0'.repeat(32)}$${'0'.repeat(64)}`;

  function cookie(request, name) {
    const cookies = (request.headers.cookie || '').split(';').map((item) => item.trim());
    return cookies.find((item) => item.startsWith(`${name}=`))?.slice(name.length + 1) || '';
  }

  function setCookie(response, name, value, maxAge) {
    const attributes = `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
    const existing = response.getHeader('Set-Cookie') || [];
    response.setHeader('Set-Cookie', [...existing, attributes]);
  }

  function session(request) {
    const value = cookie(request, sessionCookie);
    if (!/^[a-zA-Z0-9_-]{43}$/.test(value)) return undefined;
    return store.get(`SELECT users.*, sessions.hash AS session_hash, sessions.expires_at
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.hash = ? AND sessions.expires_at > ?`, security.digest(value), now());
  }

  function requireSession(request) {
    const user = session(request);
    if (!user) security.fail(401, '请先登录。');
    return user;
  }

  function startSession(request, response, userId) {
    const value = security.token();
    store.run('DELETE FROM sessions WHERE hash = ?', security.digest(cookie(request, sessionCookie)));
    store.run('INSERT INTO sessions VALUES (?, ?, ?)', security.digest(value), userId, now() + SESSION_TTL);
    setCookie(response, sessionCookie, value, SESSION_TTL / 1000);
  }

  function csrf(request) {
    const expected = cookie(request, csrfCookie);
    const provided = request.headers['x-csrf-token'];
    if (request.headers.origin !== publicOrigin || !/^[a-zA-Z0-9_-]{43}$/.test(expected) ||
      typeof provided !== 'string' || !security.equal(expected, provided)) {
      security.fail(403, '页面验证已失效，请刷新页面后重试。');
    }
  }

  function rateLimit(request, action, maximum, windowMs, subject = '') {
    const address = trustProxy ? request.headers['x-real-ip'] || request.socket.remoteAddress : request.socket.remoteAddress;
    const key = security.digest(`${action}:${subject || address}`);
    const current = store.get('SELECT * FROM rate_limits WHERE key = ?', key);
    if (!current || now() - current.started_at >= windowMs) {
      store.run('INSERT OR REPLACE INTO rate_limits VALUES (?, ?, 1)', key, now());
      return;
    }
    if (current.count >= maximum) security.fail(429, '操作较频繁，请稍后再试。');
    store.run('UPDATE rate_limits SET count = count + 1 WHERE key = ?', key);
  }

  function clientFromRequest(request) {
    const authorization = request.headers.authorization || '';
    if (!authorization.startsWith('Basic ') || authorization.length > 2048) security.fail(401, '游戏服务认证失败。');
    const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
    const split = decoded.indexOf(':');
    const id = decoded.slice(0, split);
    const secret = decoded.slice(split + 1);
    const client = store.get('SELECT * FROM clients WHERE id = ? AND enabled = 1', id);
    if (split < 1 || !client || !security.equal(security.digest(secret), client.secret_hash)) {
      rateLimit(request, 'client-auth', 60, 15 * 60_000);
      security.fail(401, '游戏服务认证失败。');
    }
    rateLimit(request, 'client', 1200, 60_000, client.id);
    return client;
  }

  function flow(parameters) {
    const clientId = parameters.get('client_id');
    const client = store.get('SELECT * FROM clients WHERE id = ? AND enabled = 1', clientId || '');
    if (!client || parameters.get('redirect_uri') !== client.redirect_uri) security.fail(400, '游戏登录回调地址未登记。');
    if (parameters.get('response_type') !== 'code' || parameters.get('code_challenge_method') !== 'S256' ||
      !/^[a-zA-Z0-9_-]{43}$/.test(parameters.get('code_challenge') || '') ||
      !/^[a-zA-Z0-9_-]{22,128}$/.test(parameters.get('state') || '')) {
      security.fail(400, '游戏登录请求不完整，请从游戏页面重新登录。');
    }
    return client;
  }

  function continuation(value) {
    if (!value) return { path: '/account', game: null };
    if (typeof value !== 'string' || !value.startsWith('/authorize?') || value.length > 2048) {
      security.fail(400, '登录返回地址无效。');
    }
    const target = new URL(value, publicOrigin);
    if (target.origin !== publicOrigin || target.pathname !== '/authorize' || target.hash) security.fail(400, '登录返回地址无效。');
    const client = flow(target.searchParams);
    return { path: target.pathname + target.search, game: { id: client.id, name: client.name } };
  }

  function issueTokens(grantId, expiresAt) {
    const accessToken = security.token();
    const refreshToken = security.token();
    store.run('INSERT INTO access_tokens VALUES (?, ?, ?)', security.digest(accessToken), grantId,
      Math.min(now() + ACCESS_TTL, expiresAt));
    store.run('INSERT INTO refresh_tokens VALUES (?, ?, ?, 0)', security.digest(refreshToken), grantId, expiresAt);
    return { access_token: accessToken, token_type: 'Bearer', expires_in: Math.min(ACCESS_TTL, expiresAt - now()) / 1000,
      refresh_token: refreshToken, refresh_expires_in: Math.max(0, Math.floor((expiresAt - now()) / 1000)) };
  }

  async function browserApi(request, response, url) {
    const route = url.pathname;
    if (request.method === 'GET' && route === '/api/auth/session') {
      let csrfToken = cookie(request, csrfCookie);
      if (!/^[a-zA-Z0-9_-]{43}$/.test(csrfToken)) {
        csrfToken = security.token();
        setCookie(response, csrfCookie, csrfToken, 3600);
      }
      const user = session(request);
      send(response, 200, { user: user ? publicUser(user) : null, csrfToken });
      return;
    }
    if (request.method === 'GET' && route === '/api/auth/flow') {
      send(response, 200, continuation(url.searchParams.get('continue')));
      return;
    }
    if (request.method === 'GET' && route === '/api/auth/account') {
      const user = requireSession(request);
      const profiles = store.all(`SELECT profiles.*, clients.name AS game_name FROM profiles
        JOIN clients ON clients.id = profiles.game_id WHERE user_id = ? ORDER BY game_id, season`, user.id);
      const matches = store.all(`SELECT results.*, matches.season, matches.created_at, clients.name AS game_name
        FROM results JOIN matches USING(game_id, match_id) JOIN clients ON clients.id = results.game_id
        WHERE results.user_id = ? ORDER BY matches.created_at DESC, results.match_id DESC LIMIT 20`, user.id);
      const games = gameProfiles(profileFiles, user.id);
      const zaizai = games.find((game) => game.id === 'zaizai');
      const board = store.zaizaiLadderReady ? leaderboardPlayers(store, 'zaizai', 'alltime') : [];
      const rankIndex = board.findIndex((player) => player.userId === user.id);
      zaizai.ladderRank = rankIndex === -1 ? null : rankIndex + 1;
      zaizai.ladder = store.zaizaiLadderReady
        ? board[rankIndex]?.rating ?? profiles.find((row) => row.game_id === 'zaizai' && row.season === 'alltime')?.rating ??
          initialRating('zaizai', 'alltime')
        : null;
      send(response, 200, { user: publicUser(user), gameProfiles: games, siegeProfile: siegeProfile(store, user.id), profiles,
        matches: matches.map((match) => ({ ...match, details: JSON.parse(match.details) })) });
      return;
    }
    if (request.method === 'GET' && route.startsWith('/api/auth/account/zaizai/visits/')) {
      const user = requireSession(request);
      const visitId = route.slice('/api/auth/account/zaizai/visits/'.length);
      const page = url.searchParams.get('page') ?? '0';
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(visitId)) security.fail(404, '没有找到这条进房记录。');
      if (!/^\d{1,4}$/.test(page)) security.fail(400, '页码无效。');
      const result = zaizaiVisit(profileFiles, user.id, visitId, Number(page));
      if (result === undefined) security.fail(503, '仔仔战绩暂不可用，请稍后重试。');
      if (result === null) security.fail(404, '没有找到这条进房记录。');
      send(response, 200, result);
      return;
    }
    if (request.method !== 'POST') security.fail(404, '接口不存在。');
    csrf(request);
    rateLimit(request, 'browser-write', 60, 60_000);
    const body = await readJson(request);
    if (route === '/api/auth/logout') {
      store.run('DELETE FROM sessions WHERE hash = ?', security.digest(cookie(request, sessionCookie)));
      setCookie(response, sessionCookie, '', 0);
      send(response, 200, { ok: true });
      return;
    }
    if (route === '/api/auth/continue') {
      requireSession(request);
      send(response, 200, continuation(body.continue));
      return;
    }
    if (route === '/api/auth/register') {
      rateLimit(request, 'register', 5, 60 * 60_000);
      const name = security.username(body.username);
      const password = security.password(body.password);
      const recoveryCode = security.recoveryCode();
      const passwordHash = await security.hashPassword(password);
      const user = { id: randomUUID(), username: name.name, created_at: now() };
      store.transaction(() => {
        const created = store.run(`INSERT INTO users VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(username_key) DO NOTHING`, user.id, name.name, name.key, passwordHash,
        security.recoveryHash(recoveryCode), user.created_at);
        if (!created.changes) security.fail(409, '这个用户名已被使用，请换一个。');
        startSession(request, response, user.id);
      });
      send(response, 201, { user: publicUser(user), recoveryCode });
      return;
    }
    if (route === '/api/auth/login' || route === '/api/auth/recover') {
      const name = security.username(body.username);
      const password = security.password(body.password);
      rateLimit(request, 'credentials-ip', 30, 15 * 60_000);
      rateLimit(request, 'credentials-user', 15, 15 * 60_000, name.key);
      const user = store.get('SELECT * FROM users WHERE username_key = ?', name.key);
      if (route === '/api/auth/login') {
        const valid = await security.verifyPassword(password, user?.password_hash || dummyHash);
        // Credentials may have been changed while scrypt ran asynchronously.
        const current = store.get('SELECT password_hash FROM users WHERE id = ?', user?.id || '');
        if (!valid || !user || current?.password_hash !== user.password_hash) security.fail(401, '用户名或密码不正确。');
        startSession(request, response, user.id);
        send(response, 200, { user: publicUser(user) });
        return;
      }
      const recoveryHash = security.recoveryHash(body.recoveryCode);
      if (!user || !security.equal(recoveryHash, user.recovery_hash)) security.fail(401, '用户名或恢复码不正确。');
      const passwordHash = await security.hashPassword(password);
      const recoveryCode = security.recoveryCode();
      store.transaction(() => {
        const updated = store.run('UPDATE users SET password_hash = ?, recovery_hash = ? WHERE id = ? AND recovery_hash = ?',
          passwordHash, security.recoveryHash(recoveryCode), user.id, recoveryHash);
        if (!updated.changes) security.fail(409, '恢复码已失效，请使用最新的恢复码。');
        store.run('DELETE FROM sessions WHERE user_id = ?', user.id);
        startSession(request, response, user.id);
      });
      send(response, 200, { user: publicUser(user), recoveryCode });
      return;
    }
    if (route === '/api/auth/password' || route === '/api/auth/recovery-code') {
      const user = requireSession(request);
      rateLimit(request, 'sensitive', 10, 15 * 60_000, user.id);
      const valid = await security.verifyPassword(security.password(body.currentPassword), user.password_hash);
      if (!valid) security.fail(401, '当前密码不正确。');
      let passwordHash = user.password_hash;
      if (route === '/api/auth/password') passwordHash = await security.hashPassword(security.password(body.password));
      const recoveryCode = security.recoveryCode();
      store.transaction(() => {
        if (!store.get('SELECT hash FROM sessions WHERE hash = ? AND expires_at > ?', user.session_hash, now())) {
          security.fail(401, '登录已失效，请重新登录。');
        }
        const updated = store.run(`UPDATE users SET password_hash = ?, recovery_hash = ?
          WHERE id = ? AND password_hash = ? AND recovery_hash = ?`, passwordHash,
        security.recoveryHash(recoveryCode), user.id, user.password_hash, user.recovery_hash);
        if (!updated.changes) security.fail(409, '账号信息已更新，请刷新页面后重试。');
        if (route === '/api/auth/password') {
          store.run('DELETE FROM sessions WHERE user_id = ?', user.id);
          startSession(request, response, user.id);
        }
      });
      send(response, 200, { recoveryCode });
      return;
    }
    if (route === '/api/auth/logout-all') {
      const user = requireSession(request);
      store.run('DELETE FROM sessions WHERE user_id = ?', user.id);
      setCookie(response, sessionCookie, '', 0);
      send(response, 200, { ok: true });
      return;
    }
    security.fail(404, '接口不存在。');
  }

  async function ssoApi(request, response, url) {
    if (url.pathname === '/api/sso/user' && request.method === 'GET') {
      const header = request.headers.authorization || '';
      if (!/^Bearer [a-zA-Z0-9_-]{43}$/.test(header)) security.fail(401, '游戏登录已失效。');
      const user = store.get(`SELECT users.*, grants.client_id FROM access_tokens
        JOIN grants ON grants.id = access_tokens.grant_id JOIN sessions ON sessions.hash = grants.session_hash
        JOIN users ON users.id = sessions.user_id JOIN clients ON clients.id = grants.client_id
        WHERE access_tokens.hash = ? AND access_tokens.expires_at > ? AND sessions.expires_at > ? AND clients.enabled = 1`,
      security.digest(header.slice(7)), now(), now());
      if (!user) security.fail(401, '游戏登录已失效。');
      send(response, 200, { user: publicUser(user), client_id: user.client_id });
      return;
    }
    if (request.method !== 'POST') security.fail(404, '接口不存在。');
    const client = clientFromRequest(request);
    const body = await readJson(request);
    if (url.pathname === '/api/sso/token') {
      if (typeof body.code !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(body.code) ||
        typeof body.code_verifier !== 'string' || !/^[a-zA-Z0-9._~-]{43,128}$/.test(body.code_verifier)) {
        security.fail(400, '登录授权码或 PKCE 校验无效。');
      }
      const result = store.transaction(() => {
        const code = store.get(`SELECT codes.*, sessions.expires_at AS session_expires_at FROM codes
          JOIN sessions ON sessions.hash = codes.session_hash
          WHERE codes.hash = ? AND codes.client_id = ? AND codes.expires_at > ? AND sessions.expires_at > ?`,
        security.digest(body.code), client.id, now(), now());
        const challenge = createHash('sha256').update(body.code_verifier).digest('base64url');
        if (!code || code.redirect_uri !== body.redirect_uri || !security.equal(code.challenge, challenge)) {
          security.fail(400, '授权码已失效或登录校验失败，请重新登录。');
        }
        store.run('DELETE FROM codes WHERE hash = ?', code.hash);
        const grantId = randomUUID();
        store.run('INSERT INTO grants VALUES (?, ?, ?)', grantId, code.session_hash, client.id);
        return issueTokens(grantId, code.session_expires_at);
      });
      send(response, 200, result);
      return;
    }
    if (url.pathname === '/api/sso/refresh') {
      if (typeof body.refresh_token !== 'string') security.fail(400, '刷新凭据无效。');
      const result = store.transaction(() => {
        const refresh = store.get(`SELECT refresh_tokens.*, sessions.expires_at AS session_expires_at
          FROM refresh_tokens JOIN grants ON grants.id = refresh_tokens.grant_id
          JOIN sessions ON sessions.hash = grants.session_hash
          WHERE refresh_tokens.hash = ? AND grants.client_id = ? AND refresh_tokens.expires_at > ? AND sessions.expires_at > ?`,
        security.digest(body.refresh_token), client.id, now(), now());
        if (!refresh) return null;
        if (refresh.used) {
          store.run('DELETE FROM grants WHERE id = ?', refresh.grant_id);
          return null;
        }
        store.run('UPDATE refresh_tokens SET used = 1 WHERE hash = ?', refresh.hash);
        store.run('DELETE FROM access_tokens WHERE grant_id = ?', refresh.grant_id);
        return issueTokens(refresh.grant_id, refresh.session_expires_at);
      });
      if (!result) security.fail(401, '刷新凭据已失效，请重新登录。');
      send(response, 200, result);
      return;
    }
    if (url.pathname === '/api/sso/revoke') {
      if (typeof body.refresh_token !== 'string') security.fail(400, '刷新凭据无效。');
      store.run(`DELETE FROM grants WHERE client_id = ? AND id IN
        (SELECT grant_id FROM refresh_tokens WHERE hash = ?)`, client.id, security.digest(body.refresh_token));
      send(response, 200, { ok: true });
      return;
    }
    security.fail(404, '接口不存在。');
  }

  function authorize(request, response, url) {
    const client = flow(url.searchParams);
    const user = session(request);
    if (!user) {
      response.writeHead(302, { Location: `/login?continue=${encodeURIComponent(url.pathname + url.search)}` });
      response.end();
      return;
    }
    const code = security.token();
    store.run('INSERT INTO codes VALUES (?, ?, ?, ?, ?, ?)', security.digest(code), user.session_hash,
      client.id, client.redirect_uri, url.searchParams.get('code_challenge'), now() + 60_000);
    const callback = new URL(client.redirect_uri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', url.searchParams.get('state'));
    response.writeHead(302, { Location: callback.href });
    response.end();
  }

  return {
    store,
    async handle(request, response, url) {
      const isPage = PAGE_PATHS.has(url.pathname);
      const isApi = url.pathname.startsWith('/api/auth/') || url.pathname.startsWith('/api/sso/') || url.pathname.startsWith('/api/game/');
      if (!isPage && !isApi && url.pathname !== '/authorize') return false;
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('X-Frame-Options', 'DENY');
      response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
      if (production && !url.pathname.startsWith('/api/sso/') && !url.pathname.startsWith('/api/game/') &&
        request.headers.host !== new URL(publicOrigin).host) {
        if (request.method === 'GET' || request.method === 'HEAD') {
          response.writeHead(302, { Location: publicOrigin + url.pathname + url.search });
          response.end();
          return true;
        }
        security.fail(421, '请从主站登录页面操作。');
      }
      store.cleanup(now());
      if (isPage) {
        if (request.method !== 'GET' && request.method !== 'HEAD') security.fail(405, '不支持的请求方式。');
        url.pathname = '/account.html';
        return false;
      }
      if (url.pathname === '/authorize' && request.method === 'GET') {
        rateLimit(request, 'authorize', 60, 60_000);
        authorize(request, response, url);
      } else if (url.pathname.startsWith('/api/auth/')) {
        await browserApi(request, response, url);
      } else if (url.pathname.startsWith('/api/sso/')) {
        await ssoApi(request, response, url);
      } else if (url.pathname.startsWith('/api/game/')) {
        await handleGameApi({ request, response, url, store, client: clientFromRequest(request), readJson, send, now });
      } else {
        security.fail(405, '不支持的请求方式。');
      }
      return true;
    },
    close() { store.close(); }
  };
}

module.exports = { createAccounts, GAME_NAMES };
