# 口令树洞 (kouling)

一个口令，实时传送文字、代码、图片、WebRTC 点对点大文件与「未读永存、拆封即焚」阅后即焚密信；无需注册，基于 Cloudflare 全栈架构零服务器成本运行。

## 核心特性
- **三段口令进入**：`x.y.z`（大小写敏感、支持中文/英文/数字/下划线），不存在自动建洞，6 小时无状态 HMAC 凭证自动续签。
- **实时房间（Durable Objects WebSocket）**：WebSocket Hibernation API + 自动 `ping/pong` 心跳、指数退避重连、在线成员列表与实时同步。
- **纯 P2P 零中转大文件直传（WebRTC）**：公共 STUN 建链、拒绝 `relay` 中转候选、分块流控背压、磁盘流式写入与断点续传。
- **图片暂存（R2）**：≤5MB 真实图片（JPEG/PNG/GIF/WebP 魔数校验与宽高解析），防盗链鉴权下载；超限自动引导一键转 P2P。
- **阅后即焚（未读永存 · 拆封即焚）**：
  - 树洞内火漆密封卡（发件人防误触二次确认 + 实时焚毁同步）；
  - 全屏沉浸「焚语秘境」（`/hole/:holeId/burn`，复古羊皮纸 / 星夜暗墨双皮肤、逐字浮现阅读、Canvas 墨屑消散动画、Web Audio 原生合成音效、可选 2.8 秒停顿自动发送）；
  - 服务端原子 `DELETE ... RETURNING` 确保并发拆封只有首次可读，列表与广播均脱敏隐藏正文，Cron 清理不误删未读焚语。

## 架构目录
- `src/`：Vite + React 18 + TypeScript + Tailwind CSS + CodeMirror 6 + WebRTC P2P + 墨屑消散引擎。
- `worker/`：独立隔离依赖的 Cloudflare Worker（Durable Objects `HoleRoom` + D1 + R2 + Cron）。
- `public/` & `docs/`：站点图标、背景图、Logo SVG 与社交预览图。
- `THIRD_PARTY_NOTICES.txt`：第三方开源致谢（含 PrivyDrop MIT 致谢）。

## 环境变量
前端（根目录 `.env.*`）：
- `VITE_SITE_NAME`：页脚站点名（默认 `口令树洞`）
- `VITE_ICP_BEIAN`：可选备案号（留空不显示）

后端（`worker/`）：
- `AUTH_SECRET`：HMAC 签名密钥（本地用 `worker/.dev.vars`，线上用 `wrangler secret put AUTH_SECRET`）
- `CORS_ORIGINS`：允许跨源的域名列表（逗号分隔）
- `PUBLIC_STUN_URLS`：公共 STUN 服务器列表（默认含 Cloudflare 与 Google STUN）

## 本地构建与测试
```bash
# 1. 构建前端
npm install
npm run build

# 2. Worker 类型检查与本地 workerd E2E 测试
cd worker
npm install
npm run typecheck
npm test
```

## 首次上线步骤
参见 [worker/README.md](worker/README.md)：创建 D1/R2、配置 `worker/wrangler.jsonc`、执行远程 D1 迁移、设置 `AUTH_SECRET` 密钥后执行 `wrangler deploy`。

## 开源协议
MIT License，详见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。
