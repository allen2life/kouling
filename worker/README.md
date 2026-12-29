# 口令树洞 Worker 后端

基于 Cloudflare 全栈架构（Worker + SQLite-backed Durable Objects WebSocket + D1 + R2 + Cron Triggers + 公共 STUN）。

## 核心能力
- **鉴权与凭证**：Web Crypto HMAC-SHA256 无状态 6 小时 Token（密钥来自 `AUTH_SECRET`）；30 秒一次性 WS Ticket 由对应 `HoleRoom` Durable Object SQLite 表原子核销，禁止复用。
- **实时房间（`HoleRoom`）**：WebSocket Hibernation API + `setWebSocketAutoResponse` 自动回复 25 秒 `ping/pong` 心跳（不唤醒 DO）；支持 `hello` / `peer-joined` / `peer-left` / `signal` / `msg.new` / `msg.update` / `msg.burned`。
- **图片暂存与安全边界**：`POST /api/holes/:holeId/files` 仅接收 ≤5MB 真实图片（JPEG/PNG/GIF/WebP 魔数校验 + 宽高解析 + 单洞 100MB / 全局 2GB 配额）；下载接口 `GET /api/holes/:holeId/files/:msgId` 强校验 Bearer Token 防盗链。普通大文件走浏览器 WebRTC P2P 直传（公共 STUN，零中转）。
- **阅后即焚**：`kind = 'burn'` 默认 `expire_at = 0`（未读永存），列表与广播严禁返回明文；单洞上限 50 条；`POST /api/holes/:holeId/messages/:msgId/burn-open` 原子 `DELETE ... RETURNING` 确保并发拆封仅首次可读并广播 `msg.burned`。
- **定时清理**：每小时 Cron 仅清理 `expire_at > 0 AND expire_at <= now` 的过期消息与对应 R2 对象（每批 ≤1000），不误删 `expire_at = 0` 的未读焚语。

## 配置说明
- 复制 `wrangler.example.jsonc` 为 `wrangler.jsonc`，填入自己的 D1 `database_id`、R2 `bucket_name` 和 `CORS_ORIGINS`。
- `assets.directory` 指向 `../dist`，`run_worker_first` 必须覆盖 `["/api/*", "/ws"]`。
- 本地开发时在 `worker/.dev.vars` 中设置 `AUTH_SECRET=your-local-secret`。

## 首次上线步骤
1. 在项目根目录构建前端：`npm install && npm run build`
2. 在 `worker/` 安装依赖：`npm install`
3. 创建 D1 与 R2：`npx wrangler d1 create kouling-db`、`npx wrangler r2 bucket create kouling-uploads`
4. 应用数据库迁移：`npx wrangler d1 migrations apply kouling-db --remote`
5. 注入生产签名密钥：`npx wrangler secret put AUTH_SECRET`
6. 部署：`npx wrangler deploy`

## 本地验证
```bash
npm run typecheck
npm test
```

## GitHub Actions 自动部署（可选）
仓库已包含 `.github/workflows/deploy.yml`（PR 合并前自动运行前端构建、Worker 类型检查与 E2E 测试；推送 `main` 在全部测试通过后执行 `wrangler deploy`，默认不自动跑远程 D1 迁移）。只需在 GitHub 仓库配置 **3 个 Secrets**：
- `CLOUDFLARE_API_TOKEN`：Cloudflare API Token（使用 **Edit Cloudflare Workers** 模板创建）
- `CLOUDFLARE_ACCOUNT_ID`：Cloudflare 账号 ID
- `WRANGLER_JSONC`：本地 `worker/wrangler.jsonc` 的完整内容

线上 `AUTH_SECRET` 通过 `wrangler secret put AUTH_SECRET` 单独注入，后续 CI 部署会自动保留。
