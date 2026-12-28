<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/logo-dark.svg" />
    <img src="./docs/logo.svg" alt="口令树洞 kouling" height="84" />
  </picture>
</p>

<p align="center">
  一个三段式口令（<code>X.Y.Z</code>），无需注册即可临时传送文本、代码、图片与文件。<br />
  基于 Cloudflare Workers + D1 + R2 一体化部署，零服务器运维。
</p>

<p align="center">
  <a href="./README.en.md">English</a> ·
  <a href="#快速部署到-cloudflare">快速部署</a> ·
  <a href="#本地开发与测试">本地开发</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

---

## 特性

- **零门槛进入**：输入 `X.Y.Z` 三段口令（每段 0–6 个英文、数字、下划线或中文字符），存在即进入，不存在自动创建新树洞。
- **多种消息类型**：支持纯文本、代码片段、图片与常见文件（文档、压缩包、源码）。
- **代码文件安全存储**：上传的 `.py`、`.js`、`.ts`、`.html` 等代码文件在 R2 中统一改存为 `.txt`，下载时通过响应头恢复原文件名并强制附件下载。
- **到期自动清理**：支持自定义消息有效期（最长 30 天），Cloudflare Cron Trigger 每小时自动清理过期消息与对应 R2 文件。
- **二维码分享**：树洞内一键生成当前链接二维码，方便跨设备扫码或复制链接进入。
- **单 Worker 一体托管**：前端静态产物由 Workers Static Assets 直接托管，`/api/*` 与 `/uploads/*` 交由 Worker 处理，无额外服务器成本。

## 架构概览

```mermaid
flowchart LR
  User["浏览器 / 手机"] --> Worker["Cloudflare Worker"]
  Worker -->|"Static Assets"| SPA["React 前端 (build/)"]
  Worker -->|"/api/*"| D1["Cloudflare D1 (树洞与消息元数据)"]
  Worker -->|"/uploads/*"| R2["Cloudflare R2 (图片与文件)"]
  Cron["Cron Trigger (0 * * * *)"] --> Worker
```

## 默认配额与限制

在 `worker/src/config.ts` 中可按需调整：

| 项目 | 默认值 |
| --- | --- |
| 单条文本长度 | 6 KB |
| 单张图片 / 单个文件 | 5 MB |
| 单个树洞最大消息数 | 1000 条 |
| 单个树洞总存储上限 | 100 MB |
| 单条消息最长保留时间 | 30 天 |
| 自动清理频率 | 每小时一次（`0 * * * *`） |

## 快速部署到 Cloudflare

1. **安装依赖并构建前端**
   ```bash
   npm install
   npm run build
   ```

2. **准备 Worker 配置**
   ```bash
   cd worker
   npm install
   cp wrangler.example.jsonc wrangler.jsonc
   npx wrangler login
   ```

3. **创建 D1 数据库与 R2 存储桶**
   ```bash
   npx wrangler d1 create kouling-db
   npx wrangler r2 bucket create kouling-uploads
   ```
   将命令返回的 `database_id` 填入 `worker/wrangler.jsonc`，并按需修改 `CORS_ORIGINS` 为你的实际域名。

4. **执行建表迁移并部署**
   ```bash
   npm run db:migrate:remote
   npm run deploy
   ```

5. **（可选）绑定自定义域名**
   在 Cloudflare Dashboard → **Workers & Pages** → `kouling` → **Settings** → **Domains & Routes** → 添加自定义域名。

> 详细部署核对清单见 [worker/README.md](./worker/README.md)。

## 本地开发与测试

```bash
# 1. 构建前端
npm install
npm run build

# 2. 初始化 Worker 本地 D1、类型检查与端到端测试
cd worker
npm install
npm run db:migrate:local
npm run typecheck
npm test

# 3. 启动本地联调服务
npm run dev
```

如需配合根目录 `npm start`（端口 `3000`）开发前端，可在 `worker/.dev.vars` 中设置：

```ini
CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
```

前端可选环境变量见 [.env.example](./.env.example)。

## 目录结构

```text
kouling-cf/
├── public/                 # HTML 模板、图标与背景资源
├── src/                    # React + TypeScript 前端
├── docs/                   # Logo 与社交预览图
└── worker/                 # Cloudflare Worker 后端
    ├── migrations/         # D1 数据库迁移脚本
    ├── src/                # API、R2 上传、清理任务
    ├── test/               # 端到端测试
    └── wrangler.example.jsonc
```

## 安全说明

- `kouling` 默认面向**临时中转与公开便捷分享**，不提供账号鉴权或端到端加密。
- 请勿在未做额外访问控制的情况下，用于存放高度敏感或长期机密的数据。
- 实际部署请将包含真实 `database_id` 的 `worker/wrangler.jsonc` 保留在本地（已加入 `.gitignore`）。

## License

[MIT](./LICENSE) © 2026 allen2life
