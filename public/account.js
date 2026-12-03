const content = document.querySelector('#account-content');
const title = document.querySelector('#page-title');
const description = document.querySelector('#page-description');
const message = document.querySelector('#account-message');
const continuePath = new URLSearchParams(location.search).get('continue') || '';
let csrfToken;

async function api(url, body) {
  const options = { credentials: 'same-origin', cache: 'no-store' };
  if (body !== undefined) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败，请稍后再试。');
  return data;
}

function routeLink(route) {
  return continuePath ? `${route}?continue=${encodeURIComponent(continuePath)}` : route;
}

function showMessage(value) {
  message.textContent = value;
}

function onSubmit(form, action) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    showMessage('');
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (error) {
      showMessage(error.message);
    } finally {
      button.disabled = false;
    }
  });
}

async function finishLogin() {
  const result = await api('/api/auth/continue', { continue: continuePath });
  location.assign(result.path);
}

function showRecovery(code) {
  title.textContent = '保存你的恢复码';
  description.textContent = '忘记密码时，可以用用户名和这份恢复码重设密码。';
  content.innerHTML = `
    <section class="account-panel account-form-panel">
      <h2>请妥善保管</h2>
      <p>恢复码只在这里显示一次。请复制到密码管理器或其他安全的位置；任何持有它的人都可以重设你的密码。</p>
      <code class="recovery-value"></code>
      <p>每次重设密码或生成新恢复码后，旧恢复码都会失效。</p>
      <form class="account-form">
        <label><span><input type="checkbox" required class="recovery-confirm"> 我已妥善保存恢复码</span></label>
        <button class="account-button" type="submit">保存完成，继续</button>
      </form>
    </section>`;
  content.querySelector('code').textContent = code;
  onSubmit(content.querySelector('form'), finishLogin);
}

function authForm(mode) {
  const register = mode === '/register';
  const recover = mode === '/recover';
  const label = register ? '注册账号' : recover ? '重设密码' : '登录';
  title.textContent = label;
  document.title = `${label} · 玄天游戏`;
  content.innerHTML = `
    <section class="account-panel account-form-panel">
      <form class="account-form">
        <label>用户名
          <input name="username" autocomplete="username" minlength="2" maxlength="24" required>
          ${register ? '<small>2–24 个中文、英文、数字、下划线或短横线；英文大小写视为相同。</small>' : ''}
        </label>
        ${recover ? '<label>恢复码<input name="recoveryCode" autocomplete="off" spellcheck="false" required></label>' : ''}
        <label>${recover ? '新密码' : '密码'}
          <input name="password" type="password" autocomplete="${register || recover ? 'new-password' : 'current-password'}" minlength="8" maxlength="128" required>
          ${register || recover ? '<small>8–128 个字符。</small>' : ''}
        </label>
        ${register || recover ? '<label>确认密码<input name="confirmPassword" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label>' : ''}
        <button class="account-button" type="submit">${label}</button>
      </form>
      <nav class="account-links" aria-label="账号操作">
        <a data-route="${register ? '/login' : '/register'}">${register ? '已有账号，前往登录' : '创建账号'}</a>
        ${recover ? '<a data-route="/login">返回登录</a>' : '<a data-route="/recover">忘记密码</a>'}
      </nav>
      <p class="account-hint">注册无需邮箱或手机号。你也可以返回游戏，以游客身份继续游玩。</p>
    </section>`;
  content.querySelectorAll('[data-route]').forEach((link) => { link.href = routeLink(link.dataset.route); });
  onSubmit(content.querySelector('form'), async (values) => {
    if ((register || recover) && values.password !== values.confirmPassword) throw new Error('两次输入的密码不一致。');
    const endpoint = register ? 'register' : recover ? 'recover' : 'login';
    const result = await api(`/api/auth/${endpoint}`, values);
    content.querySelector('form').reset();
    if (result.recoveryCode) showRecovery(result.recoveryCode);
    else await finishLogin();
  });
}

function textElement(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

const gameTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });
const outcomes = { win: '胜利', loss: '失败', draw: '平局' };

function outcomeClass(outcome) {
  return outcome === 'win' ? 'game-win' : outcome === 'loss' ? 'game-loss' : '';
}

function gameMatch(match, grouped) {
  const row = document.createElement('li');
  row.append(textElement('strong', outcomes[match.outcome] || '未知结果', outcomeClass(match.outcome)), ' · ',
    grouped ? `第 ${match.gameNumber} 小局` : `${match.roomName} · 第 ${match.gameNumber} 局`);
  row.append(textElement('small', `${gameTime.format(match.endedAt)} · ${match.rounds} 回合` +
    (match.winnerName ? ` · 胜者：${match.winnerName}` : '')));
  if (match.participants?.length) {
    row.append(textElement('small', '结算生命：' + match.participants.map((player) => `${player.name} ${player.hp}`).join('、')));
  }
  return row;
}

function roomVisit(visit) {
  const row = document.createElement('li');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.append(textElement('strong', visit.roomName), ` · ${visit.games} 局 · `,
    textElement('span', `${visit.wins} 胜`, 'game-win'), ' / ',
    textElement('span', `${visit.losses} 负`, 'game-loss'), ` / ${visit.draws} 平`);
  const exited = visit.exitedAt != null ? gameTime.format(visit.exitedAt) : visit.interrupted ? '未记录' : '仍在房间';
  summary.append(textElement('small', `进入：${gameTime.format(visit.enteredAt)} · 退出：${exited}`));
  details.append(summary);
  row.append(details);
  if (!visit.games) {
    details.append(textElement('p', '此次进房没有已结算的小局。'));
    return row;
  }
  const list = textElement('ul', '', 'account-history visit-matches');
  const feedback = textElement('p', '');
  feedback.setAttribute('role', 'status');
  const more = textElement('button', '加载更多小局', 'account-button secondary');
  more.type = 'button';
  more.hidden = true;
  let page = 0;
  async function load() {
    if (more.disabled) return;
    more.disabled = true;
    feedback.textContent = '正在读取小局…';
    try {
      const result = await api(`/api/auth/account/zaizai/visits/${encodeURIComponent(visit.id)}?page=${page}`);
      list.append(...result.matches.map((match) => gameMatch(match, true)));
      page += 1;
      feedback.textContent = list.childElementCount ? '' : '此次进房没有已结算的小局。';
      more.textContent = '加载更多小局';
      more.hidden = !result.hasMore;
    } catch (error) {
      feedback.textContent = error.message || '小局暂不可用，请稍后重试。';
      more.textContent = '重试';
      more.hidden = false;
    } finally {
      more.disabled = false;
    }
  }
  details.addEventListener('toggle', () => { if (details.open && page === 0) void load(); });
  more.addEventListener('click', load);
  details.append(list, feedback, more);
  return row;
}

function gameProfileCard(game) {
  const card = textElement('article', '', 'account-profile game-profile');
  card.append(textElement('h3', game.name));
  const ladder = document.createElement('div');
  const rating = game.id === 'zaizai' ? game.ladder ?? '暂不可用' : '待开放';
  const score = textElement('p', String(rating), 'rating');
  if (game.id === 'zaizai' && game.ladderRank != null) {
    score.append('\u00a0', textElement('strong', `#${game.ladderRank}`, 'ladder-rank'));
  }
  ladder.append(textElement('span', '天梯分数', 'rating-label'), score);
  card.append(ladder);
  if (!game.available) {
    card.append(textElement('p', '战绩暂不可用，请稍后刷新。'));
    return card;
  }
  const stats = textElement('p', `累计登录：${game.loginDays} 天 · `);
  if (game.id !== 'zaizai') {
    stats.append('成就：待开放');
  } else if (game.achievementCount == null) {
    stats.append('成就：暂不可用');
  } else {
    stats.append('已完成成就：', textElement('strong', String(game.achievementCount), 'achievement-count'), ' 项');
  }
  card.append(stats);
  const modeLabel = textElement('label', '对局模式：', 'game-mode');
  const modeSelect = document.createElement('select');
  for (const mode of game.modes) {
    modeSelect.append(new Option(mode.available ? mode.name : `${mode.name}（待开放）`, mode.id));
  }
  modeLabel.append(modeSelect);
  const records = document.createElement('div');
  const room = document.createElement('div');
  const mode = game.modes.find((entry) => entry.id === 'room');
  const totals = document.createElement('p');
  totals.append(`总场次 ${mode.games} · `, textElement('span', `${mode.wins} 胜`, 'game-win'), ' / ',
    textElement('span', `${mode.losses} 负`, 'game-loss'), ` / ${mode.draws} 平`);
  room.append(totals);
  const entries = game.id === 'zaizai' ? game.visits.map(roomVisit) : game.matches.map((match) => gameMatch(match, false));
  room.append(textElement('h4', '详细记录'));
  if (entries.length) {
    const list = textElement('ul', '', 'account-history');
    list.append(...entries);
    room.append(textElement('p', game.id === 'zaizai' ? '最近进房' : '最近对局'), list);
  } else {
    room.append(textElement('p', game.id === 'zaizai' ? '还没有进房记录。' : '还没有对局记录。'));
  }
  const pending = textElement('p', '此模式待开放。');
  pending.hidden = true;
  modeSelect.addEventListener('change', () => {
    room.hidden = modeSelect.value !== 'room';
    pending.hidden = !room.hidden;
  });
  records.append(room, pending);
  card.append(modeLabel, records);
  return card;
}

function siegeMatch(match) {
  const row = textElement('li', '', 'siege-result');
  const label = { win: '胜', loss: '负', draw: '平' }[match.outcome];
  const delta = match.ratingDelta > 0 ? `+${match.ratingDelta}` : String(match.ratingDelta);
  const area = textElement('span', '面积：');
  const { selfArea, opponentArea } = match;
  if (selfArea == null || opponentArea == null) {
    area.append('—');
  } else {
    const selfColor = selfArea > opponentArea ? 'game-win' : selfArea < opponentArea ? 'game-loss' : '';
    const opponentColor = selfArea > opponentArea ? 'game-loss' : selfArea < opponentArea ? 'game-win' : '';
    area.append(textElement('b', String(selfArea), selfColor), '：', textElement('b', String(opponentArea), opponentColor));
  }
  row.append(textElement('time', gameTime.format(match.playedAt)), textElement('strong', label, outcomeClass(match.outcome)),
    textElement('span', `分数变化：${delta}`), area);
  return row;
}

function siegeProfileCard(game) {
  const card = textElement('article', '', 'account-profile game-profile');
  card.append(textElement('h3', game.name), textElement('span', '天梯分数', 'rating-label'),
    textElement('p', String(game.ladder), 'rating'));
  const label = textElement('label', '对局模式：', 'game-mode');
  const select = document.createElement('select');
  for (const group of game.groups) select.append(new Option(group.name, group.id));
  label.append(select);
  const records = document.createElement('div');
  const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
  const areaDiff = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });
  function showGroup() {
    const group = game.groups.find((entry) => entry.id === select.value);
    const winRate = group.winRate == null ? '—' : percent.format(group.winRate);
    const totals = textElement('p', `总场次 ${group.games} · `);
    totals.append(textElement('span', `${group.wins} 胜`, 'game-win'), ' / ',
      textElement('span', `${group.losses} 负`, 'game-loss'), ` / ${group.draws} 平 · 胜率 ${winRate}`);
    const average = group.averageAreaDiff == null ? '—' : areaDiff.format(group.averageAreaDiff);
    records.replaceChildren(totals, textElement('p', `平均终局面积差：${average}`), textElement('h4', '最近对局'));
    if (group.recent.length === 0) {
      records.append(textElement('p', '还没有对局记录。'));
      return;
    }
    const list = textElement('ul', '', 'account-history');
    list.append(...group.recent.map(siegeMatch));
    records.append(list);
  }
  select.addEventListener('change', showGroup);
  showGroup();
  card.append(label, records);
  return card;
}

async function showAccount() {
  const data = await api('/api/auth/account');
  title.textContent = '我的账号';
  description.textContent = '查看你的游戏战绩和登录记录，管理账号安全。';
  content.innerHTML = `
    <section class="account-panel account-welcome">
      <div><h2 id="username"></h2><p id="joined"></p></div>
      <div class="account-actions"><button class="account-button secondary" id="logout">退出登录</button><button class="account-button secondary" id="logout-all">退出所有设备和游戏</button></div>
    </section>
    <section class="account-panel"><h2>游戏战绩</h2><div class="game-profiles" id="game-profiles"></div></section>
    <div class="account-security">
      <section class="account-panel">
        <h2>修改密码</h2>
        <form class="account-form" id="password-form">
          <label>当前密码<input name="currentPassword" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label>
          <label>新密码<input name="password" type="password" autocomplete="new-password" required minlength="8" maxlength="128"></label>
          <label>确认新密码<input name="confirmPassword" type="password" autocomplete="new-password" required minlength="8" maxlength="128"></label>
          <small>修改后会退出其他设备和游戏，并生成新的恢复码。</small>
          <button class="account-button" type="submit">更新密码</button>
        </form>
      </section>
      <section class="account-panel">
        <h2>重新生成恢复码</h2>
        <p>旧恢复码遗失或泄露时，可以用当前密码生成新恢复码，旧码立即失效。</p>
        <form class="account-form" id="recovery-form">
          <label>当前密码<input name="currentPassword" type="password" autocomplete="current-password" required minlength="8" maxlength="128"></label>
          <button class="account-button secondary" type="submit">生成新恢复码</button>
        </form>
      </section>
    </div>`;
  document.querySelector('#username').textContent = data.user.username;
  document.querySelector('#joined').textContent = `加入于 ${new Date(data.user.createdAt).toLocaleDateString('zh-CN')}`;
  document.querySelector('#game-profiles').append(siegeProfileCard(data.siegeProfile), ...data.gameProfiles.map(gameProfileCard));
  async function logout(endpoint) {
    showMessage('');
    try { await api(endpoint, {}); location.assign('/login'); }
    catch (error) { showMessage(error.message); }
  }
  document.querySelector('#logout').addEventListener('click', () => logout('/api/auth/logout'));
  document.querySelector('#logout-all').addEventListener('click', () => logout('/api/auth/logout-all'));
  onSubmit(document.querySelector('#password-form'), async (values) => {
    if (values.password !== values.confirmPassword) throw new Error('两次输入的密码不一致。');
    const result = await api('/api/auth/password', values);
    showRecovery(result.recoveryCode);
  });
  onSubmit(document.querySelector('#recovery-form'), async (values) => {
    const result = await api('/api/auth/recovery-code', values);
    showRecovery(result.recoveryCode);
  });
}

async function initialize() {
  try {
    const session = await api('/api/auth/session');
    csrfToken = session.csrfToken;
    const flow = await api(`/api/auth/flow?continue=${encodeURIComponent(continuePath)}`);
    if (flow.game) description.textContent = `登录后返回「${flow.game.name}」。`;
    if (location.pathname === '/account' || location.pathname === '/account.html') {
      if (!session.user) { location.replace('/login'); return; }
      await showAccount();
      return;
    }
    if (session.user && !['/recover', '/register'].includes(location.pathname)) {
      content.innerHTML = '<section class="account-panel account-form-panel"><h2 id="signed-in"></h2><form class="account-form"><button type="submit" class="account-button">继续</button></form><p class="account-links"><a href="/account">管理账号或退出登录</a></p></section>';
      document.querySelector('#signed-in').textContent = `已登录为 ${session.user.username}`;
      onSubmit(content.querySelector('form'), finishLogin);
      return;
    }
    authForm(location.pathname);
  } catch (error) {
    content.replaceChildren();
    showMessage(error.message || '账号服务暂时不可用，请稍后刷新重试。');
  }
}

initialize();
