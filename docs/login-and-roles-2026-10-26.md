# 登录与两种身份（2026-10-26）

公开站 `https://mive.top` 增加登录界面：**访客匿名只读**，**管理员用账号密码登录**后可做部署者操作（清空收件箱、改推送配置、写入凭据、触发更新）。

## 入口

- 页面：`https://mive.top/login`（顶栏右上角的「访客 / 管理员」也可以进）
- 账号：`zzw`　密码：`123456`（默认值，见下方“怎么改”）
- 访客不需要账号，直接访问站点即可；未登录就是访客。

## 怎么实现的

| 部分 | 改动 |
|---|---|
| `orchestrator/src/api.ts` | 新增 `GET /auth/me`、`POST /auth/login`、`POST /auth/logout`；登录成功下发**同一枚** `vra_token` cookie |
| `desktop/src/verticals/finance/lib/auth.ts` | `fetchAuth / loginAdmin / logoutAdmin / useAuth`，前端只问“我是谁” |
| `desktop/src/verticals/finance/pages/Login.tsx` | 登录页：访客进入 + 管理员登录/退出 |
| `desktop/src/verticals/finance/router.tsx` | 增加 `/login` 路由 |
| `desktop/src/verticals/finance/components/layout/Layout.tsx` | 顶栏身份标记 `AuthChip` |
| `desktop/src/verticals/finance/pages/Inbox.tsx` | 「全部标为已读 / 清空」只对管理员显示；访客看到“管理员登录后可清空” |

**权限校验没有新增第二套。** 登录拿到的 cookie 就是原来的部署者 cookie（值与 `.local/api.token` 相同），所以 `operatorOk()` / `deleteDeny()` 这些既有闸门一行没改，仍然是服务端唯一裁判。前端只是不把按钮摆给访客看。

## 安全属性

- Cookie：`HttpOnly; SameSite=Strict; Path=/; Max-Age=604800`（7 天）。前端 JS 读不到，密码不落前端。
- 登录失败限流：同一来源 10 分钟内失败 5 次即锁定，锁定期间正确密码也拒绝。计数在内存里，重启 API 会清零。
- 密码用 SHA-256 摘要后 `timingSafeEqual` 比较，避免按字符提前返回。
- 站点走 HTTPS（http 一律 301 到 https），cookie 不会被明文传输。
- 🔴 仍需知道：这枚 cookie 等价于 API 令牌，拿到它就有部署者权限；`123456` 是弱口令，公开站点上可被暴力尝试（有 5 次/10 分钟的上限）。要换密码：在 `/etc/vibe-research.env` 加一行 `VRA_ADMIN_PASSWORD=新密码`，再 `systemctl restart vibe-research-api`。用户名同理用 `VRA_ADMIN_USER`。

## 访客能做什么

只读：首页、每日复盘、收盘复盘、A股盘中、美股雷达、全球新闻、产业研究、个股深挖、回测、自选与持仓、研报、提醒列表。
不能：清空/标记收件箱、改推送 webhook、写 AI 凭据、触发更新、删除台账记录（服务端一律 403 并返回提示）。

## 回滚

- 后端：`orchestrator/src/api.ts.bak-20261026-221432`
- 前端：`desktop/dist.bak-20261026-181652`（这是加登录之前那版 dist，含 2.2.4 与侧边栏入口）
- 回滚后 `systemctl restart vibe-research-api` + `systemctl reload nginx`。
