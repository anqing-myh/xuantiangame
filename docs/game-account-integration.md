# 游戏接入玄天账号中心

账号中心为 `https://www.xuantiangame.com`，采用带 PKCE 的授权码交接协议。各游戏后端通过 HTTP Basic 认证兑换短期令牌。所有 POST 接口使用 `Content-Type: application/json`，请求正文和字段以本文为准。

## 游戏后端配置

每个游戏独立保存以下环境变量，值来自账号中心的客户端管理命令：

```text
XUANTIAN_AUTH_ORIGIN=https://www.xuantiangame.com
XUANTIAN_CLIENT_ID=bigarm
XUANTIAN_CLIENT_SECRET=<该游戏专属秘密>
XUANTIAN_REDIRECT_URI=https://bigarm.xuantiangame.com/auth/callback
```

密钥和访问／刷新令牌只放在游戏后端，不写进前端、localStorage 或 URL。游客继续使用当前游客标识，游戏后端验证成功的账号使用中心返回的不可变 `user.id` 作为关联键。用户名用于显示，不作为存档主键。

## 登录与注册跳转

1. 游戏后端生成随机 `state` 与 `code_verifier`，保存在发起登录的浏览器对应的服务器会话中，有效期 5 分钟。支持多个标签页时按 state 分别保存。
2. 计算 `code_challenge = BASE64URL(SHA256(code_verifier))`，构造 `/authorize` 地址并重定向浏览器。
3. 主站已登录时直接发出一次性授权码，尚未登录时先展示登录页。用户可切换注册或找回密码，回跳信息会保留。
4. 游戏回调先比较收到的 state 与该浏览器发起时保存的值，检查有效期，随后单次消耗 state。校验通过后由游戏后端兑换授权码。
5. 访问 `/api/sso/user` 获取中心用户，建立游戏自己的服务器会话，并轮换游戏会话 Cookie。推荐 Cookie 使用 `__Host-` 前缀及 `Secure; HttpOnly; SameSite=Lax; Path=/`，并省略 Domain。
6. 用 303 跳转回游戏干净的首页地址，移除 code 和 state。回调响应设置 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`，回调页不要加载第三方资源。

生成地址的 Node.js 示例：

```js
const { randomBytes, createHash } = require('node:crypto');

const state = randomBytes(32).toString('base64url');
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
// 在该浏览器的后端会话内保存 state、verifier、expiresAt，回调时读取并消费。
const authorizeUrl = new URL('/authorize', process.env.XUANTIAN_AUTH_ORIGIN);
authorizeUrl.search = new URLSearchParams({
  response_type: 'code',
  client_id: process.env.XUANTIAN_CLIENT_ID,
  redirect_uri: process.env.XUANTIAN_REDIRECT_URI,
  state,
  code_challenge: challenge,
  code_challenge_method: 'S256'
});
```

游戏的「登录」按钮跳转到该地址。「注册」按钮可跳转到 `/register?continue=` 加 URL 编码后的 `/authorize?...` 相对路径；注册后先展示恢复码，用户确认保存后才返回游戏。找回密码页面为 `/recover`。普通站内访问可以直接使用 `/login` 和 `/register`。

| 授权请求字段 | 要求 |
| --- | --- |
| `response_type` | `code` |
| `client_id` | 已登记并启用的游戏 ID |
| `redirect_uri` | 与登记值完全一致 |
| `state` | 22–128 字符，base64url 字符集，后端随机生成并校验 |
| `code_challenge_method` | `S256` |
| `code_challenge` | SHA-256 结果的 base64url，无填充，43 字符 |

只有管理员能登记或修改回调地址，任意用户返回 URL 不会被接受。

## 令牌接口

除用户信息查询外，以下接口要求游戏后端的 Basic 认证：

```js
const authorization = `Basic ${Buffer.from(
  `${process.env.XUANTIAN_CLIENT_ID}:${process.env.XUANTIAN_CLIENT_SECRET}`
).toString('base64')}`;
const response = await fetch(new URL('/api/sso/token', process.env.XUANTIAN_AUTH_ORIGIN), {
  method: 'POST',
  headers: { Authorization: authorization, 'Content-Type': 'application/json' },
  body: JSON.stringify({ code, code_verifier: savedVerifier, redirect_uri: process.env.XUANTIAN_REDIRECT_URI })
});
if (!response.ok) throw new Error('登录交接失败，请重新登录');
const tokens = await response.json();
```

`code` 有效期 60 秒，只能兑换一次。返回 `access_token`、`token_type: Bearer`、`expires_in`（通常 900 秒）、`refresh_token`、`refresh_expires_in`。令牌和授权码在数据库中只保存 SHA-256 摘要。主站会话最长 30 天，游戏令牌有效期不会超出所属主站会话。

| 路径 | 方法与请求 | 返回 |
| --- | --- | --- |
| `/api/sso/token` | POST，Basic，`{code, code_verifier, redirect_uri}` | 访问／刷新令牌 |
| `/api/sso/user` | GET，`Authorization: Bearer <access_token>` | `{user: {id, username, createdAt}, client_id}` |
| `/api/sso/refresh` | POST，Basic，`{refresh_token}` | 新访问／刷新令牌 |
| `/api/sso/revoke` | POST，Basic，`{refresh_token}` | 撤销对应游戏授权，`{ok: true}` |

刷新会轮换令牌并撤销该授权下的旧访问令牌。重复使用旧刷新令牌会撤销整组游戏授权。游戏后端必须对同一会话的刷新操作串行化，多个并发请求共用同一个刷新 Promise；网络中断导致结果不确定时，要求重新登录，避免盲目重试旧刷新令牌。

主站退出当前会话会撤销从该会话派生的游戏凭据；「退出所有设备和游戏」、修改密码及恢复密码会撤销该账号的所有旧凭据。游戏在需要确认登录身份的操作前向 `/api/sso/user` 校验，401 后可尝试串行刷新，仍失败则清除游戏会话。若游戏缓存身份，撤销同步延迟等于缓存时长；关键写操作应实时校验。

游戏自己的「退出」应调用 revoke 并清除本地会话。再次登录时主站仍有会话便可直接完成交接，需要退出所有游戏时引导用户进入主站 `/account`。

## 战绩与天梯

这些接口只接受游戏后端的 Basic 认证。每个客户端只能访问 `/api/game/<自己的 client_id>/...`。先由游戏服务器判定胜负、计算分数变化，再上报中心，浏览器不能直接提交战绩。凭据代表该游戏全部数据的写入权限。

### 提交对局

`POST /api/game/bigarm/matches` 示例：

```json
{
  "matchId": "room-20261130-0001",
  "season": "2026-s1",
  "players": [
    {"userId": "<中心返回的用户 UUID>", "outcome": "win", "ratingDelta": 25, "details": {"rounds": 8}},
    {"userId": "<另一玩家的 UUID>", "outcome": "loss", "ratingDelta": -25}
  ]
}
```

游客无需出现在 players 中，全员游客对局不向中心上报。`matchId` 在本游戏内唯一，采用字母、数字、`_.:-`，最长 100 字符。`season` 采用字母、数字、下划线或短横线，最长 40 字符，省略时为 `alltime`。

每次包含 1–32 位已注册玩家，outcome 为 `win` / `loss` / `draw`，ratingDelta 是 -1000 至 1000 的整数，不参与天梯的对局可填 0。details 是每人最多 2 KB 的 JSON 对象，整个请求最多 64 KB。

仔仔 `alltime` 初始分为 1200，其他游戏和赛季仍为 1000，最低为 0。返回的实际 `ratingDelta` 反映最低分截断，`ratingAfter` 是结算后的分数。计分公式由游戏后端决定。仔仔以单实例、单一写入方运行，开局读取主站当前分数，结算扣分不穿过 0。

首次成功返回 201，相同内容的重复提交返回 200 和 `duplicate: true`，不重复加分；相同 matchId 的内容不同返回 409。对局、全部玩家结果和分数在单个事务中提交。网络失败时保留原 matchId 和原内容重试；游戏后端可建立持久化待上报队列，避免中心暂时不可用导致战绩遗失。

### 查询

| 路径 | 返回 |
| --- | --- |
| `GET /api/game/bigarm/players/<userId>` | 用户基本信息与该游戏各赛季战绩、分数 |
| `GET /api/game/bigarm/leaderboard?season=2026-s1` | 该赛季按分数排序的前 100 位玩家 |

仔仔使用以下两个接口，均使用游戏后端的 Basic 凭据：

- `GET /api/game/zaizai/players/<id>`：返回 `{"initialRating":1200,"user":{"id":"<id>"},"seasons":[{"season":"alltime","rating":1216}]}`。已知账号尚无记录时仍返回 200，缺少 `alltime` 项表示使用初始分，不创建赛季资料。未知账号返回 404。
- `GET /api/game/zaizai/leaderboard?season=alltime`：返回 `{"initialRating":1200,"season":"alltime","players":[{"userId":"<id>","username":"玩家","rating":1216}]}`。中心按分数降序选出前 100 名；无榜单数据时返回空数组。

若旧数据需核查，仔仔天梯接口和新非零上报返回 503；零分上报和已接收对局的幂等重试照常处理。成功迁移后旧对局的结算快照不变，重放只返回原结算，不再次加分。仔仔端在天梯不可用时继续普通对局，不显示替代分数，也不生成 Elo 变化。

`/account` 展示本人在两个游戏库里的战绩，仔仔天梯分数从主站账号库读取，与游戏后端查询一致。游戏后端的查询范围限于本游戏。

## 接入验证

验证游客游玩、从游戏注册并保存恢复码后返回、已登录主站时快速返回、错误 state 拒绝、重复回调拒绝、令牌刷新、全局退出后游戏重新验证失效、重复上报不加分、两个游戏的分数独立。旧游客存档需要由各游戏制定归属规则，中心不会自动认领浏览器内的游客记录。
