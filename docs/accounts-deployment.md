# 账号服务部署

账号中心与主页在同一个 Node 进程运行，继续监听 `127.0.0.1:3300`。使用 Node.js 22.16 或更高版本，建议使用受支持的 LTS。Node 22 会输出内置 SQLite 的 ExperimentalWarning，运行测试和服务仍可正常使用。账号库与原点赞 JSON 分开存储，账号库位置由 `AUTH_DB_FILE` 指定。

## 服务器首次配置

以下命令在宝塔 root 终端执行。部署目录沿用 `/www/wwwroot/xuantiangame`，运行用户沿用 systemd 中的 `www`。如果实际配置不同，调整对应路径。

```bash
install -d -m 0750 -o www -g www /www/wwwroot/xuantiangongzuozhan-data
install -d -m 0755 /etc/systemd/system/xuantiangame.service.d
cat > /etc/systemd/system/xuantiangame.service.d/accounts.conf <<'UNIT'
[Service]
Environment=NODE_ENV=production
Environment=PORT=3300
Environment=PUBLIC_ORIGIN=https://www.xuantiangame.com
Environment=AUTH_DB_FILE=/www/wwwroot/xuantiangongzuozhan-data/accounts.sqlite
Environment=TRUST_PROXY=1
UMask=0077
UNIT
systemctl daemon-reload
```

`PUBLIC_ORIGIN` 必须与账号中心浏览器地址完全一致。生产环境使用 HTTPS，主站 Cookie 仅属于 `www.xuantiangame.com`。根域名下的账号页面会跳转到 www，建议在宝塔将根域名整体重定向到 www。`TRUST_PROXY=1` 适用于本服务仅监听本机、Nginx 用 `X-Real-IP $remote_addr` 覆盖请求头的当前部署方式。

本机提交推送后，现有 Webhook 会运行测试并重启服务。测试使用隔离的临时数据库，即使部署环境存在 `AUTH_DB_FILE`，也不会访问生产账号库。首次应用上述环境设置后，手动重启一次：

```bash
systemctl restart xuantiangame.service
systemctl status xuantiangame.service --no-pager
curl -I http://127.0.0.1:3300/login -H 'Host: www.xuantiangame.com'
curl -I https://www.xuantiangame.com/login
```

浏览器访问 `/register` 完成注册并保存恢复码，在 `/account` 查看账号。新账号战绩为空，游戏接入并上报对局后才会显示。

## Nginx

继续将整个站点代理到 3300。账号页面、`/authorize` 和所有 `/api/` 路径必须转发到 Node，并保留 `Set-Cookie` 和账号响应的 `Cache-Control: no-store`。

```nginx
location ^~ /
{
    proxy_pass http://127.0.0.1:3300;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    expires off;
    proxy_cache off;
}
```

## 注册三个游戏客户端

客户端管理命令以 `www` 身份运行，以免生成 root 所有的数据库文件。每条 `client:add` 会输出该游戏专属的 `client_secret`，请保存到相应游戏后端的环境配置。中心数据库只保存秘密的 SHA-256 摘要，原始值只在生成时输出。

```bash
cd /www/wwwroot/xuantiangame
runuser -u www -- env AUTH_DB_FILE=/www/wwwroot/xuantiangongzuozhan-data/accounts.sqlite /www/server/nodejs/v26.13.1/bin/node scripts/manage-auth.js client:add zaizai https://zaizai.xuantiangame.com/auth/callback
runuser -u www -- env AUTH_DB_FILE=/www/wwwroot/xuantiangongzuozhan-data/accounts.sqlite /www/server/nodejs/v26.13.1/bin/node scripts/manage-auth.js client:add bigarm https://bigarm.xuantiangame.com/auth/callback
runuser -u www -- env AUTH_DB_FILE=/www/wwwroot/xuantiangongzuozhan-data/accounts.sqlite /www/server/nodejs/v26.13.1/bin/node scripts/manage-auth.js client:add lastdawn https://lastdawn.xuantiangame.com/auth/callback
```

这些是为后续游戏接入预定的回调路径。各游戏需要实现相应路由后再添加登录按钮。若某游戏采用其他路径，可在轮换命令中指定新的完整回调地址。查看配置与轮换密钥：

```bash
runuser -u www -- env AUTH_DB_FILE=/www/wwwroot/xuantiangongzuozhan-data/accounts.sqlite /www/server/nodejs/v26.13.1/bin/node scripts/manage-auth.js clients
runuser -u www -- env AUTH_DB_FILE=/www/wwwroot/xuantiangongzuozhan-data/accounts.sqlite /www/server/nodejs/v26.13.1/bin/node scripts/manage-auth.js client:rotate bigarm
```

轮换会撤销该游戏既有授权码和令牌，需要同步更新游戏后端的秘密。通过 `client:disable bigarm` 可以关闭该游戏接入。三个客户端独立配置，创建和轮换不需要重启账号中心。

## 主站个人页读取游戏战绩

主站只读打开仔仔和大臂各自的个人页数据库。默认路径如下，已有同一路径的部署不需要增加环境变量。

| 游戏 | 默认路径 | 路径覆盖变量 |
| --- | --- | --- |
| 仔仔 | `/var/lib/xuantian-games/zaizai-outbox/profiles.sqlite` | `ZAIZAI_PROFILE_DB_FILE` |
| 大臂 | `/var/lib/xuantian-games/bigarm-outbox/profiles.sqlite` | `BIGARM_PROFILE_DB_FILE` |

如果路径不同，将对应变量加到 `accounts.conf`，再执行 `systemctl daemon-reload` 并重启主站。默认部署无需修改 Nginx 或重新登记游戏客户端。部署后可在宝塔终端用主站运行用户核对两个库：

```bash
runuser -u www -- /www/server/nodejs/v26.13.1/bin/node -e '
const { DatabaseSync } = require("node:sqlite");
for (const filename of process.argv.slice(1)) {
  try {
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      for (const table of ["login_days", "match_results", "room_visits"]) {
        db.prepare("SELECT 1 FROM " + table + " LIMIT 1").get();
      }
      console.log(filename + ": 可读");
    } finally { db.close(); }
  } catch (error) {
    console.error(filename + ": " + error.message);
    process.exitCode = 1;
  }
}' /var/lib/xuantian-games/zaizai-outbox/profiles.sqlite /var/lib/xuantian-games/bigarm-outbox/profiles.sqlite
```

若检查失败，先确认游戏已创建数据库，再用 `namei -l <数据库路径>` 查看目录和文件权限。主站用户需能穿过各级目录并读取该文件；若库启用了 WAL，还需能读取对应的 SQLite 辅助文件。权限应只授予主站运行用户，避免把游戏目录或数据库对所有用户开放。

登录主站 `/account` 后用同一账号与两个游戏各自的 `/profile` 对照。两个游戏从个人页功能上线后各自统计北京时间登录日和胜负平；仔仔可展开进房小局，大臂直接显示最近对局。仔仔天梯分从主站账号库读取，大臂天梯仍显示「待开放」。主站账号库保留旧战绩；旧登录日和进出房时间没有来源，无法补算。仔仔已迁移的旧小局分差为 0，重启导致的未记录退房时间显示为「未记录」。

## 升级仔仔天梯

1. **推送主站前先备份账号库。** 在主站目录用已有的 `backup` 命令创建快照，见下节。保留该快照直到上线验收完成。
2. 推送并部署主站，启动时会在同一个事务内检查并迁移。只有 `zaizai/alltime` 原为 1000 且无非零上报的资料升到 1200；战绩、历史结算和其他赛季不动。
3. 在主站目录运行下列命令确认迁移状态。若显示 `blocked`，先核查生产库中仔仔 `alltime` 的非零结算或异常分数，暂不更新仔仔；不要手工覆盖分数或强行更改数据库版本。

   ```bash
   cd /www/wwwroot/xuantiangame
   runuser -u www -- env AUTH_DB_FILE=/www/wwwroot/xuantiangongzuozhan-data/accounts.sqlite /www/server/nodejs/v26.13.1/bin/node scripts/manage-auth.js zaizai:check
   ```

4. 确认状态为 `ready`，并确认下节两个游戏库的快照已创建，再到游戏仓库根目录执行 `bash zaizai/update.sh`。不需要改 Nginx 或轮换客户端密钥。
5. 用两个测试账号核对仔仔 `/profile`、公开 `/leaderboard` 和主站 `/account`。检查新账号无赛季资料时显示 1200、首次零分上报后仍为 1200、首次非零对局两人的分差与最终分一致。在测试环境用原对局号和原请求再上报一次，确认返回 `duplicate: true` 且分数和场次都未再次变化。游戏排行榜有短时间缓存，可等约 30 秒再核对。

## 备份与恢复

线上运行期间用 SQLite 备份 API 分别创建三个库的快照。在宝塔 root 终端运行；升级前备份账号库时可先单独运行第一组账号库命令。两个游戏在各自 `XUANTIAN_MATCH_OUTBOX` 目录启动后创建 `profiles.sqlite`，正常更新不会删除它们。若生产路径不同，为下面两条游戏备份命令传入实际的 `ZAIZAI_PROFILE_DB_FILE` 或 `BIGARM_PROFILE_DB_FILE`。

```bash
cd /www/wwwroot/xuantiangame || exit 1
stamp=$(date +%Y%m%d-%H%M%S)
node_bin=/www/server/nodejs/v26.13.1/bin/node
install -d -m 0700 -o www -g www /www/backup/xuantian-accounts /www/backup/xuantian-zaizai /www/backup/xuantian-bigarm || exit 1
runuser -u www -- env AUTH_DB_FILE=/www/wwwroot/xuantiangongzuozhan-data/accounts.sqlite "$node_bin" scripts/manage-auth.js backup "/www/backup/xuantian-accounts/accounts-$stamp.sqlite.backup" || exit 1

backup_status=0
runuser -u www -- "$node_bin" scripts/manage-auth.js backup:profile zaizai "/www/backup/xuantian-zaizai/profiles-$stamp.sqlite.backup" || backup_status=1
runuser -u www -- "$node_bin" scripts/manage-auth.js backup:profile bigarm "/www/backup/xuantian-bigarm/profiles-$stamp.sqlite.backup" || backup_status=1
exit "$backup_status"
```

将上述脚本加入宝塔定时任务，每天备份，并将三份快照一同另存到其他存储位置。各库分别取得一致快照，时间点可能略有差异。原有 `reactions.json` 和游戏待上报队列仍单独备份。SQLite 正在运行时，直接复制主 `.sqlite` 文件可能遗漏 WAL 中的新数据。恢复某个游戏库时，先停止该游戏服务，备份并移走原 `profiles.sqlite` 及其 `-wal`、`-shm` 文件，再将该游戏快照恢复到相同路径，保留原来的所有者和权限。

需要恢复时，先停止主页服务，备份并移走当前 `.sqlite`、`-wal`、`-shm` 三个文件，再将指定快照复制为 `AUTH_DB_FILE` 所指的文件，设置所有者 `www:www`、权限 600，最后启动服务。恢复旧快照也会恢复快照内的旧凭据状态；恢复后应通知用户重新生成恢复码并按需轮换游戏密钥。

日志排查：

```bash
journalctl -u xuantiangame.service -n 80 --no-pager
```

本仓库包含主页和账号服务。各游戏的登录接入、游客存档归属和计分规则在各自仓库中实施。已有三个游戏可继续以游客身份运行。
