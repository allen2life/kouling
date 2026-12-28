# kouling — Cloudflare 全栈部署指南（Worker + D1 + R2）

本目录包含 Cloudflare Workers 后端源码、D1 迁移脚本与本地端到端测试。根目录的前端静态产物（`../build`）由本 Worker 通过 Static Assets 一体托管。

## 本地开发与验证

1. **构建前端产物（项目根目录）**
   ```bash
   npm run build
   ```
   `public/.assetsignore` 会随构建复制到 `build/.assetsignore`，部署时自动忽略 `*.psd` 和 `*.map`。

2. **安装 Worker 依赖并应用本地 D1 迁移（`worker/` 目录）**
   ```bash
   cd worker
   npm install
   npm run db:migrate:local
   ```

3. **类型检查与自动化端到端测试**
   ```bash
   npm run typecheck
   npm test
   ```
   > 端到端测试默认加载 `./wrangler.example.jsonc` 并使用本地模拟的 D1/R2，无需先填写线上 `database_id`。

4. **本地联调运行**
   ```bash
   npm run dev
   ```
   - 如需配合根目录 `npm start`（端口 3000）联调，可在 `worker/.dev.vars` 中设置：
     ```ini
     CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
     ```
   - 定时清理任务（`scheduled`）已包含在 `npm test` 端到端测试中；线上由 Cloudflare Cron Triggers 按 `0 * * * *` 自动触发。

---

## 首次上线操作清单

> 以下命令除构建前端外均在 `worker/` 目录执行。

### 1. 复制配置并登录 Cloudflare 账号
```bash
cp wrangler.example.jsonc wrangler.jsonc
npx wrangler login
```

### 2. 创建远程 D1 数据库并回填 ID
```bash
npx wrangler d1 create kouling-db
```
将命令输出中的 `database_id` 替换到 `worker/wrangler.jsonc` 的：
```jsonc
"database_id": "REPLACE_WITH_YOUR_D1_DATABASE_ID"
```

### 3. 创建远程 R2 存储桶
```bash
npx wrangler r2 bucket create kouling-uploads
```
若使用其他桶名，同步修改 `worker/wrangler.jsonc` 中的 `r2_buckets[0].bucket_name`。

### 4. 配置允许的跨域来源
将 `worker/wrangler.jsonc` 中 `vars.CORS_ORIGINS` 的 `https://example.com` 改为你的实际域名（多个域名用英文逗号分隔）。

### 5. 执行远程 D1 建表迁移
```bash
npm run db:migrate:remote
```

### 6. 构建前端生产包并部署 Worker
在项目根目录构建最新前端：
```bash
cd ..
npm run build
```
回到 `worker/` 目录部署：
```bash
cd worker
npm run deploy
```

### 7. 绑定自定义域名
前提：你的域名已接入 Cloudflare DNS。
- **方式 A（推荐，Dashboard）**：Cloudflare Dashboard → **Workers & Pages** → `kouling` → **Settings** → **Domains & Routes** → **Add** → **Custom Domain**。
- **方式 B（配置声明）**：在 `worker/wrangler.jsonc` 顶层加入：
  ```jsonc
  "routes": [
    { "pattern": "your-domain.example.com", "custom_domain": true }
  ]
  ```
  然后重新执行 `npm run deploy`。

### 8. 上线后核对项
- 打开站点，创建树洞并直接刷新 `/hole/<holeId>` 确认 SPA 路由正常。
- 测试发送文本、代码、图片与文件消息，并验证文件下载与图片展示。
- 在 Dashboard → Worker → **Settings** → **Triggers** 确认每小时 Cron Trigger（`0 * * * *`）已生效。
