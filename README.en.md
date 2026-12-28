<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/logo-dark.svg" />
    <img src="./docs/logo.svg" alt="kouling" height="84" />
  </picture>
</p>

<p align="center">
  A passphrase-based (<code>X.Y.Z</code>) temporary relay for text, code, images, and files.<br />
  No registration required · Self-hosted on Cloudflare Workers + D1 + R2.
</p>

<p align="center">
  <a href="./README.md">中文文档</a> ·
  <a href="#quick-deploy">Quick Deploy</a> ·
  <a href="#local-development">Local Dev</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

---

## Features

- **No sign-up**: Enter a 3-segment passphrase (`X.Y.Z`, 0–6 letters/digits/underscores/CJK chars per segment). Opens an existing space or creates a new one automatically.
- **Rich payloads**: Text snippets, code blocks, images, documents, archives, and source files.
- **Safe code storage**: Uploaded code files (`.py`, `.js`, `.ts`, `.html`, etc.) are stored as `.txt` in R2 and served as forced attachments with the original filename.
- **Auto-expiration**: Configurable retention (up to 30 days) with an hourly Cron Trigger purging expired rows and R2 objects.
- **Single-Worker hosting**: Serves the React SPA via Workers Static Assets alongside `/api/*` and `/uploads/*`.

## Quick Deploy

```bash
# 1. Build frontend
npm install && npm run build

# 2. Configure Worker
cd worker && npm install
cp wrangler.example.jsonc wrangler.jsonc
npx wrangler login

# 3. Provision D1 & R2
npx wrangler d1 create kouling-db
npx wrangler r2 bucket create kouling-uploads
# Update database_id and CORS_ORIGINS in worker/wrangler.jsonc

# 4. Migrate & deploy
npm run db:migrate:remote
npm run deploy
```

## Local Development

```bash
npm install && npm run build
cd worker && npm install
npm run db:migrate:local
npm run typecheck
npm test
npm run dev
```

Optional frontend overrides are documented in [.env.example](./.env.example).

## Security Note

`kouling` is designed for **temporary convenience sharing** without accounts or end-to-end encryption. Do not store sensitive or long-term confidential data without adding access control.

## License

[MIT](./LICENSE) © 2026 allen2life
