const { fail, digest } = require('./account-security');
const { initialRating, isZaizaiLadder } = require('./game-rating');

function requireZaizaiLadder(store) {
  if (!store.zaizaiLadderReady) fail(503, '仔仔天梯暂不可用。');
}

function seasonName(value = 'alltime') {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(value)) fail(400, '赛季标识无效。');
  return value;
}

function leaderboardPlayers(store, gameId, season) {
  return store.all(`SELECT profiles.user_id AS userId, users.username, profiles.rating,
    profiles.played, profiles.wins, profiles.losses, profiles.draws FROM profiles JOIN users ON users.id = profiles.user_id
    WHERE game_id = ? AND season = ? ORDER BY rating DESC, played DESC, user_id LIMIT 100`, gameId, season);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function matchInput(body) {
  if (typeof body.matchId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(body.matchId)) fail(400, '对局编号无效。');
  if (!Array.isArray(body.players) || body.players.length < 1 || body.players.length > 32) fail(400, '每次可提交 1–32 位已登录玩家。');
  const players = body.players.map((player) => {
    if (!player || typeof player.userId !== 'string' || !/^[a-f0-9-]{36}$/.test(player.userId) ||
      !['win', 'loss', 'draw'].includes(player.outcome) || !Number.isInteger(player.ratingDelta) ||
      Math.abs(player.ratingDelta) > 1000) fail(400, '玩家、对局结果或分数变化无效。');
    const details = player.details ?? {};
    if (!details || typeof details !== 'object' || Array.isArray(details) || Buffer.byteLength(JSON.stringify(details)) > 2048) {
      fail(400, '每位玩家的附加战绩需为不超过 2 KB 的 JSON 对象。');
    }
    return { userId: player.userId, outcome: player.outcome, ratingDelta: player.ratingDelta, details: canonical(details) };
  }).sort((a, b) => a.userId.localeCompare(b.userId));
  if (new Set(players.map((player) => player.userId)).size !== players.length) fail(400, '同一对局不能重复包含同一玩家。');
  return { matchId: body.matchId, season: seasonName(body.season), players };
}

async function handleGameApi({ request, response, url, store, client, readJson, send, now }) {
  const prefix = `/api/game/${client.id}/`;
  if (!url.pathname.startsWith(prefix)) fail(403, '游戏凭据只能访问自己的游戏数据。');
  const resource = url.pathname.slice(prefix.length);
  if (request.method === 'POST' && resource === 'matches') {
    const input = matchInput(await readJson(request));
    const hash = digest(JSON.stringify(input));
    const result = store.transaction(() => {
      const existing = store.get('SELECT payload_hash FROM matches WHERE game_id = ? AND match_id = ?', client.id, input.matchId);
      if (existing) {
        if (existing.payload_hash !== hash) fail(409, '该对局编号已存在，内容与本次提交不一致。');
        return { duplicate: true };
      }
      const ladder = isZaizaiLadder(client.id, input.season);
      if (ladder && input.players.some((player) => player.ratingDelta !== 0)) requireZaizaiLadder(store);
      const base = ladder && !store.zaizaiLadderReady ? 1000 : initialRating(client.id, input.season);
      for (const player of input.players) {
        if (!store.get('SELECT id FROM users WHERE id = ?', player.userId)) fail(400, '对局中包含不存在的账号。');
      }
      store.run('INSERT INTO matches VALUES (?, ?, ?, ?, ?)', client.id, input.matchId, input.season, hash, now());
      for (const player of input.players) {
        store.run(`INSERT INTO profiles (user_id, game_id, season, rating) VALUES (?, ?, ?, ?)
          ON CONFLICT DO NOTHING`, player.userId, client.id, input.season, base);
        const profile = store.get('SELECT * FROM profiles WHERE user_id = ? AND game_id = ? AND season = ?', player.userId, client.id, input.season);
        const rating = Math.max(0, profile.rating + player.ratingDelta);
        if (rating > 2_000_000_000) fail(400, '天梯分数超出范围。');
        store.run(`UPDATE profiles SET rating = ?, played = played + 1,
          wins = wins + ?, losses = losses + ?, draws = draws + ?
          WHERE user_id = ? AND game_id = ? AND season = ?`, rating,
        Number(player.outcome === 'win'), Number(player.outcome === 'loss'), Number(player.outcome === 'draw'),
        player.userId, client.id, input.season);
        store.run('INSERT INTO results VALUES (?, ?, ?, ?, ?, ?, ?)', client.id, input.matchId, player.userId,
          player.outcome, rating - profile.rating, rating, JSON.stringify(player.details));
      }
      return { duplicate: false };
    });
    const players = store.all(`SELECT user_id AS userId, outcome, rating_delta AS ratingDelta,
      rating_after AS ratingAfter, details FROM results WHERE game_id = ? AND match_id = ? ORDER BY user_id`, client.id, input.matchId);
    send(response, result.duplicate ? 200 : 201, { matchId: input.matchId, season: input.season, ...result,
      players: players.map((player) => ({ ...player, details: JSON.parse(player.details) })) });
    return;
  }
  if (request.method === 'GET' && resource === 'leaderboard') {
    const season = seasonName(url.searchParams.get('season') || undefined);
    const ladder = isZaizaiLadder(client.id, season);
    if (ladder) requireZaizaiLadder(store);
    const players = leaderboardPlayers(store, client.id, season);
    send(response, 200, ladder ? {
      initialRating: initialRating(client.id, season), season,
      players: players.map(({ userId, username, rating, played, wins }) => ({ userId, username, rating, games: played, wins }))
    } : { season, players });
    return;
  }
  if (request.method === 'GET' && /^players\/[a-f0-9-]{36}$/.test(resource)) {
    const userId = resource.slice('players/'.length);
    const user = store.get('SELECT id, username FROM users WHERE id = ?', userId);
    if (!user) fail(404, '玩家不存在。');
    const profiles = store.all('SELECT season, rating, played, wins, losses, draws FROM profiles WHERE user_id = ? AND game_id = ? ORDER BY season', userId, client.id);
    if (client.id === 'zaizai') {
      requireZaizaiLadder(store);
      send(response, 200, { initialRating: initialRating(client.id, 'alltime'), user: { id: user.id },
        seasons: profiles.map(({ season, rating }) => ({ season, rating })) });
    } else {
      send(response, 200, { user, profiles });
    }
    return;
  }
  fail(404, '接口不存在。');
}

module.exports = { handleGameApi, leaderboardPlayers };
