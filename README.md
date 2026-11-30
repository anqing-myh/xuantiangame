# 玄天游戏

玄灵的独立游戏导航页，提供仔仔、大臂和末日黎明三个游戏的在线游玩入口、更新日志与开发者介绍。主页提供共用账号中心，支持中文用户名、密码注册与恢复码找回密码；游客仍可游玩。各游戏接入后可分别保存战绩与天梯分数。主页保留轻量点赞计数，属个人非商业用途。

## 本地开发

需要 Node.js 22.16 或更高版本，无第三方运行时依赖。使用 Node 内置 SQLite，Node 22 可能显示实验性功能提示。

```sh
npm run dev
```

打开 `http://127.0.0.1:3000`。运行测试：

```sh
npm test
```

生产启动：

```sh
npm start
```

`PORT` 可更改 Node 端口，`DATA_FILE` 可指定点赞 JSON 文件路径。默认监听 `127.0.0.1`，适合由 Nginx/Caddy 反向代理并提供 HTTPS。

账号页面为 `/login`、`/register`、`/recover`、`/account`。`AUTH_DB_FILE` 指定账号 SQLite 路径，默认与点赞 JSON 同目录；`PUBLIC_ORIGIN` 指定账号中心地址，本地默认为 `http://127.0.0.1:3000`，生产环境默认为 `https://www.xuantiangame.com`。`.env.example` 提供变量说明，可用 `node --env-file=.env src/server.js` 加载本地 `.env`，npm start 本身不自动加载它。

服务启动会自动初始化数据库结构。注册后恢复码只显示一次，密码与恢复码均不以明文存储。账号数据需要定期备份。

服务器部署与游戏客户端登记参见 [账号部署说明](docs/accounts-deployment.md)，各游戏的接口、登录交接和战绩上报参见 [游戏接入说明](docs/game-account-integration.md)。生产数据库、客户端密钥和备份均应保存在 Git 仓库之外。

## 长期运行

宝塔部署时将 `PORT` 设为 `3300`，并用宝塔 Node 项目管理器配置常驻和自动重启；Nginx 将根域名与 `www.xuantiangame.com` 反向代理到 `http://127.0.0.1:3300`，提供有效 TLS 证书。确认两个主机名都解析到主页服务器、服务用户对点赞数据目录有写权限，并定期备份数据。主页的稳定运行不保证三个子站本身稳定；应分别管理各自进程、存档和网络连接。如果子站使用 WebSocket 联机，反向代理需要保留 WebSocket Upgrade 请求头。

## 备案说明

页脚并列显示“京ICP备2026080947号-1”与带图标的“京公网安备11010802051459号”，分别链接到工信部和公安备案查询平台。

## 背景图

主页使用 `assets/xuantian.png` 作为全页星空背景，并有深色渐变遮罩和移动端裁切适配。展示图片也位于 `assets/`，由服务器通过 `/assets/...` 提供。服务启动时根据图片内容生成版本号，并自动为 HTML 和 CSS 中的图片链接添加 `?v=...`，版本链接允许浏览器缓存一年。更换图片后提交并部署重启，版本号自动变化；预加载与 CSS 使用相同链接，不会重复下载。修改图片路径时仍需同步更新 HTML 与 CSS。

HTML、CSS、JS 等资源使用 ETag 校验，未变更时返回 304，不重复发送内容。点赞 API 禁止缓存。宝塔 Nginx 反向代理中的 `expires 1m` 和额外的 `Cache-Control` 设置应移除，以免覆盖或冲突；完整配置见 [图片缓存配置](docs/browser-cache.md)。无痕窗口、清除缓存、强制刷新或浏览器清理磁盘缓存后，图片仍可能重新下载。


## Baota panel deployment

Follow [docs/baota-deployment.md](docs/baota-deployment.md) to upload and configure the Node service, reverse proxy, DNS, and HTTPS.

## GitHub push deployment

For private SSH access keys, Baota Git Manager, and GitHub Webhooks, follow [docs/github-baota-auto-deploy.md](docs/github-baota-auto-deploy.md).
