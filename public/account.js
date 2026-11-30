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

async function showAccount() {
  const data = await api('/api/auth/account');
  title.textContent = '我的账号';
  description.textContent = '你的游戏战绩和天梯分数，会在游戏接入账号服务后显示。';
  content.innerHTML = `
    <section class="account-panel account-welcome">
      <div><h2 id="username"></h2><p id="joined"></p></div>
      <div class="account-actions"><button class="account-button secondary" id="logout">退出登录</button><button class="account-button secondary" id="logout-all">退出所有设备和游戏</button></div>
    </section>
    <section class="account-panel"><h2>游戏战绩与天梯</h2><div class="account-profiles" id="profiles"></div></section>
    <section class="account-panel"><h2>最近对局</h2><ul class="account-history" id="history"></ul></section>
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
  const profiles = document.querySelector('#profiles');
  if (!data.profiles.length) profiles.append(textElement('p', '还没有已关联的游戏战绩。登录接入账号服务的游戏并完成对局后，战绩会显示在这里。'));
  for (const profile of data.profiles) {
    const card = document.createElement('article');
    card.className = 'account-profile';
    card.append(textElement('h3', profile.game_name), textElement('p', `赛季 ${profile.season}`),
      textElement('p', String(profile.rating), 'rating'), textElement('p', `${profile.played} 场 · ${profile.wins} 胜 / ${profile.losses} 负 / ${profile.draws} 平`));
    profiles.append(card);
  }
  const history = document.querySelector('#history');
  if (!data.matches.length) history.append(textElement('li', '还没有对局记录。'));
  const outcomes = { win: '胜利', loss: '失利', draw: '平局' };
  for (const match of data.matches) {
    const item = textElement('li', `${match.game_name} · ${outcomes[match.outcome]} · ${match.rating_delta >= 0 ? '+' : ''}${match.rating_delta} 分`);
    item.append(textElement('small', `${new Date(match.created_at).toLocaleString('zh-CN')} · ${match.season} · 对局 ${match.match_id}`));
    history.append(item);
  }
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
