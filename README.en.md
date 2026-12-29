# kouling (Passphrase Treehole)

A passphrase-based realtime relay for text, code, images, zero-relay WebRTC P2P file transfers, and burn-after-reading secrets — powered by Cloudflare Workers, Durable Objects WebSockets, D1, R2, Cron Triggers, and public STUN.

## Features
- **3-segment passphrase rooms** (`x.y.z`, case-sensitive, auto-created on first entry) with stateless 6-hour HMAC-SHA256 tokens.
- **Realtime Durable Object rooms**: WebSocket Hibernation API with platform auto-response `ping/pong` heartbeats, reconnect sync, and live peer presence.
- **Zero-relay WebRTC P2P file transfer**: public STUN only (`relay` candidates rejected), chunked flow control, streaming disk writes, and resumable transfers.
- **Image hosting on R2**: magic-byte verified JPEG/PNG/GIF/WebP up to 5MB with dimension extraction and bearer-authenticated downloads; oversized files smoothly fall back to P2P.
- **Burn-after-reading (unread forever, destroyed on open)**:
  - Wax-seal cards inside the room (with self-open confirmation and live `msg.burned` sync).
  - Fullscreen **Burn Sanctuary** (`/hole/:holeId/burn`) with Parchment / Midnight Ink themes, organic char-by-char reveal, Canvas ink-particle dissolve, synthesized Web Audio sounds, and optional 2.8s idle auto-send.
  - Atomic `DELETE ... RETURNING` guarantees only the first opener reads the message; list and WS broadcasts always redact plaintext, and Cron skips `expire_at = 0` unread secrets.

## Setup & Local Testing
```bash
# Frontend (Vite + React + TypeScript)
npm install
npm run build

# Worker (isolated dependencies)
cd worker
npm install
npm run typecheck
npm test
```

For first-time Cloudflare deployment (creating D1/R2, applying migrations, setting `AUTH_SECRET`, and deploying), see [worker/README.md](worker/README.md).

## License
MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
