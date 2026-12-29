import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';
import {
  deriveRoomCredentials,
  sha256Hex,
  splitPastedPassphrase,
} from '../../src/pwd.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_DIR = path.resolve(__dirname, '..');
const MIGRATION_SQL = fs.readFileSync(
  path.join(WORKER_DIR, 'migrations', '0001_init.sql'),
  'utf8',
);

const server = createTestHarness({
  root: WORKER_DIR,
  workers: [
    {
      configPath: './wrangler.example.jsonc',
      vars: {
        AUTH_SECRET: 'test-only-hmac-secret-do-not-use-in-prod-123456',
        CORS_ORIGINS: 'https://example.com,http://localhost:5173',
        PUBLIC_STUN_URLS: 'stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302',
      },
    },
  ],
});

let baseUrl;
let worker;
let env;

function apiFetch(pathname, init) {
  return fetch(new URL(pathname, baseUrl), init);
}

function authHeaders(token, extra = {}) {
  return {
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

async function applyMigrationSql(db, sqlText) {
  const statements = sqlText
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await db.prepare(stmt).run();
  }
}

function nodeDerive(passphrase) {
  return {
    roomHash: crypto.createHash('sha256').update(`${passphrase}:id`, 'utf8').digest('hex'),
    roomToken: crypto.createHash('sha256').update(`${passphrase}:auth`, 'utf8').digest('hex'),
  };
}

async function enter(passphrase) {
  const { roomHash, roomToken } = nodeDerive(passphrase);
  const res = await apiFetch('/api/enter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomHash, roomToken }),
  });
  assert.equal(res.status, 200, `enter failed for ${passphrase}`);
  const body = await res.json();
  assert.equal(body.room_token, undefined, 'response must never leak room_token');
  assert.equal(body.roomToken, undefined, 'response must never leak roomToken');
  return { ...body, roomHash, roomToken };
}

function buildValidPngBytes() {
  // 1x1 透明 PNG
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
}

function buildSyntheticGifBytes(frameCount) {
  const header = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    0x02, 0x00, 0x03, 0x00, 0x00, 0x00, 0x00, // 2x3
  ];
  const singleFrame = [
    0x2c,
    0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0x02,
    0x01, 0x44,
    0x00,
  ];
  const out = new Uint8Array(header.length + singleFrame.length * frameCount + 1);
  out.set(header, 0);
  let offset = header.length;
  for (let i = 0; i < frameCount; i++) {
    out.set(singleFrame, offset);
    offset += singleFrame.length;
  }
  out[offset] = 0x3b;
  return out;
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];

    ws.addEventListener('message', (ev) => {
      const parsed = JSON.parse(String(ev.data));
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        if (w.predicate(parsed)) {
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });

    ws.addEventListener('open', () => {
      resolve({
        ws,
        messages,
        waitFor(predicate, timeoutMs = 4000) {
          const existing = messages.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((x) => x.timer === timer);
              if (idx >= 0) waiters.splice(idx, 1);
              rej(new Error(`Timed out waiting for WS message; seen=${JSON.stringify(messages)}`));
            }, timeoutMs);
            waiters.push({ predicate, resolve: res, timer });
          });
        },
        close() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.addEventListener('close', () => res(), { once: true });
            ws.close();
          });
        },
      });
    });

    ws.addEventListener('error', (err) => reject(err));
  });
}

test.before(async () => {
  const started = await server.listen();
  baseUrl = started.url;
  worker = server.getWorker();
  env = await worker.getEnv();
  await applyMigrationSql(env.DB, MIGRATION_SQL);
});

test.after(async () => {
  await server.close();
});

test('0. 前端口令双哈希派生与 Node crypto 字节级一致 & 粘贴拆分规则', () => {
  const cases = [
    ['abc', 'def', '123'],
    ['Ab', 'Cd', '12'],
    ['龙族', '树洞', '秘密'],
    ['a b', 'c d', 'e f'],
    ['  龙 族  ', '  !@#$%^&*  ', '  🐉🔥✨  '],
    ['mixed_1', '中A-2', '🔒3!'],
  ];
  for (const parts of cases) {
    const trimmed = parts.map((p) => p.trim()).join('.');
    const expected = nodeDerive(trimmed);
    const actual = deriveRoomCredentials(parts);
    assert.deepEqual(actual, expected, `hash mismatch for ${JSON.stringify(parts)}`);
    assert.equal(sha256Hex(`${trimmed}:id`), expected.roomHash);
    assert.equal(sha256Hex(`${trimmed}:auth`), expected.roomToken);
  }

  // 粘贴拆分：含分隔符且恰好 3 段合法内容才拆；保留段内空格
  assert.deepEqual(splitPastedPassphrase('龙 族.树洞。秘密'), ['龙 族', '树洞', '秘密']);
  assert.deepEqual(splitPastedPassphrase('  a  ·  b c  .  d  '), ['a', 'b c', 'd']);
  // 禁止对无分隔符普通词强行均分三段
  assert.equal(splitPastedPassphrase('hello'), null);
  assert.equal(splitPastedPassphrase('龙族测试词组'), null);
  // 段数不对或含空段拒绝自动拆分
  assert.equal(splitPastedPassphrase('a.b'), null);
  assert.equal(splitPastedPassphrase('a.b.c.d'), null);
  assert.equal(splitPastedPassphrase('a..c'), null);
  assert.equal(splitPastedPassphrase('123456789.b.c'), null);
});

test('1. /api/config、双哈希建洞、拒绝明文字段、HMAC 鉴权、错 token 401 与防串洞', async () => {
  const cfgRes = await apiFetch('/api/config');
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(cfgRes.headers.get('x-frame-options'), 'DENY');
  const cfg = await cfgRes.json();
  assert.equal(cfg.stunEnabled, false);
  assert.ok(Array.isArray(cfg.stunUrls) && cfg.stunUrls.length >= 2);
  assert.equal(cfg.maxUnreadBurn, 50);

  // 所有明文字段名（pwd / kouling / passphrase）必须返回 400 + plaintext_kouling_rejected
  for (const key of ['pwd', 'kouling', 'passphrase']) {
    const res = await apiFetch('/api/enter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [key]: 'Ab.Cd.12' }),
    });
    assert.equal(res.status, 400, `expected 400 for ${key}`);
    const body = await res.json();
    assert.equal(body.err_code, 'plaintext_kouling_rejected');
  }

  // 非法哈希格式
  const badHash = await apiFetch('/api/enter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomHash: 'short', roomToken: 'also-short' }),
  });
  assert.equal(badHash.status, 400);

  // 跨源 Origin 拒绝
  const evilOrigin = await apiFetch('/api/config', {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(evilOrigin.status, 403);

  // 大小写敏感建洞
  const a = await enter('Ab.Cd.12');
  const b = await enter('ab.cd.12');
  assert.notEqual(a.holeId, b.holeId);
  assert.equal(a.holeId, a.roomHash);
  assert.equal(a.expiresIn, 21600);

  // 重复进入返回同一 holeId，且响应绝不泄露 room_token
  const a2 = await enter('Ab.Cd.12');
  assert.equal(a2.holeId, a.holeId);

  // 同 roomHash 但错误 roomToken -> 401
  const wrongTok = await apiFetch('/api/enter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomHash: a.roomHash, roomToken: b.roomToken }),
  });
  assert.equal(wrongTok.status, 401);

  // 未携带 Token -> 401
  const noAuth = await apiFetch(`/api/holes/${a.holeId}/messages`);
  assert.equal(noAuth.status, 401);

  // 携带错误 Token -> 401
  const badToken = await apiFetch(`/api/holes/${a.holeId}/messages`, {
    headers: authHeaders('invalid.token'),
  });
  assert.equal(badToken.status, 401);

  // 串洞访问 -> 403
  const crossHole = await apiFetch(`/api/holes/${b.holeId}/messages`, {
    headers: authHeaders(a.token),
  });
  assert.equal(crossHole.status, 403);
});

test('2. 消息收发、分页、延期、P2P 卡片创建与 p2p-bind', async () => {
  const { holeId, token } = await enter('msg.pg.1');
  const peerA = '11111111-1111-4111-8111-111111111111';
  const peerB = '22222222-2222-4222-8222-222222222222';

  const ids = [];
  for (let i = 1; i <= 5; i++) {
    const res = await apiFetch(`/api/holes/${holeId}/messages`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        kind: i % 2 === 0 ? 'code' : 'text',
        content: `hello-${i}`,
        meta: i % 2 === 0 ? { lang: 'js' } : {},
        expireKey: '2h',
        peerId: peerA,
        senderTag: 'Alice',
      }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    ids.push(body.id);
  }

  // 分页：先取最新 2 条，再用 beforeId 往前翻
  const p1 = await (
    await apiFetch(`/api/holes/${holeId}/messages?limit=2`, { headers: authHeaders(token) })
  ).json();
  assert.equal(p1.hasMore, true);
  assert.deepEqual(
    p1.messages.map((m) => m.content),
    ['hello-4', 'hello-5'],
  );

  const p2 = await (
    await apiFetch(`/api/holes/${holeId}/messages?beforeId=${p1.messages[0].id}&limit=2`, {
      headers: authHeaders(token),
    })
  ).json();
  assert.equal(p2.hasMore, true);
  assert.deepEqual(
    p2.messages.map((m) => m.content),
    ['hello-2', 'hello-3'],
  );

  // 延期
  const extRes = await apiFetch(`/api/holes/${holeId}/messages/${ids[0]}/extend`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ expireKey: '1d' }),
  });
  assert.equal(extRes.status, 200);
  const extBody = await extRes.json();
  assert.ok(extBody.expireAt > Math.floor(Date.now() / 1000) + 80000);

  // P2P 卡片 + p2p-bind
  const fileId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const p2pRes = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      kind: 'p2p_file',
      content: 'archive.zip',
      meta: { fileId, size: 1024 * 1024, mime: 'application/zip' },
      expireKey: '2h',
      peerId: peerA,
      senderTag: 'Alice',
    }),
  });
  assert.equal(p2pRes.status, 201);
  const p2pMsg = await p2pRes.json();

  const bindRes = await apiFetch(`/api/holes/${holeId}/messages/${p2pMsg.id}/p2p-bind`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ peerId: peerB, senderTag: 'Bob' }),
  });
  assert.equal(bindRes.status, 200);
  const bindBody = await bindRes.json();
  assert.equal(bindBody.peerId, peerB);
});

test('3. 图片上传（魔数拦截、非图片拒绝、宽高解析、R2 存取、Token 防盗链下载）', async () => {
  const { holeId, token } = await enter('img.r2.1');
  const other = await enter('img.r2.2');

  // 上传表单含明文字段 -> 400 + plaintext_kouling_rejected
  for (const key of ['pwd', 'kouling', 'passphrase']) {
    const plainForm = new FormData();
    plainForm.append('file', new File([buildValidPngBytes()], 'valid.png', { type: 'image/png' }));
    plainForm.append('expireKey', '2h');
    plainForm.append(key, 'Ab.Cd.12');
    const plainRes = await apiFetch(`/api/holes/${holeId}/files`, {
      method: 'POST',
      headers: authHeaders(token),
      body: plainForm,
    });
    assert.equal(plainRes.status, 400, `expected 400 for form field ${key}`);
    const body = await plainRes.json();
    assert.equal(body.err_code, 'plaintext_kouling_rejected');
  }

  // 伪造 PNG 被魔数拦截
  const fakeForm = new FormData();
  fakeForm.append(
    'file',
    new File([new TextEncoder().encode('<script>alert(1)</script>')], 'fake.png', {
      type: 'image/png',
    }),
  );
  const fakeRes = await apiFetch(`/api/holes/${holeId}/files`, {
    method: 'POST',
    headers: authHeaders(token),
    body: fakeForm,
  });
  assert.equal(fakeRes.status, 400);

  // 非图片文件拒绝
  const txtForm = new FormData();
  txtForm.append('file', new File([new TextEncoder().encode('plain text')], 'note.txt'));
  const txtRes = await apiFetch(`/api/holes/${holeId}/files`, {
    method: 'POST',
    headers: authHeaders(token),
    body: txtForm,
  });
  assert.equal(txtRes.status, 400);

  // 合法 GIF 宽高解析 (2x3)
  const gifForm = new FormData();
  gifForm.append('file', new File([buildSyntheticGifBytes(2)], 'anim.gif', { type: 'image/gif' }));
  gifForm.append('expireKey', '2h');
  const gifRes = await apiFetch(`/api/holes/${holeId}/files`, {
    method: 'POST',
    headers: authHeaders(token),
    body: gifForm,
  });
  assert.equal(gifRes.status, 201);
  const gifMsg = await gifRes.json();
  assert.equal(gifMsg.meta.w, 2);
  assert.equal(gifMsg.meta.h, 3);
  assert.equal(gifMsg.meta.mime, 'image/gif');

  // 合法 PNG 上传与防盗链下载
  const pngBytes = buildValidPngBytes();
  const pngForm = new FormData();
  pngForm.append('file', new File([pngBytes], 'valid.png', { type: 'image/png' }));
  pngForm.append('expireKey', '2h');
  const pngRes = await apiFetch(`/api/holes/${holeId}/files`, {
    method: 'POST',
    headers: authHeaders(token),
    body: pngForm,
  });
  assert.equal(pngRes.status, 201);
  const pngMsg = await pngRes.json();
  assert.equal(pngMsg.meta.w, 1);
  assert.equal(pngMsg.meta.h, 1);

  // 无 Token 下载 -> 401
  const noAuthDl = await apiFetch(`/api/holes/${holeId}/files/${pngMsg.id}`);
  assert.equal(noAuthDl.status, 401);

  // 他洞 Token 下载 -> 403
  const crossDl = await apiFetch(`/api/holes/${holeId}/files/${pngMsg.id}`, {
    headers: authHeaders(other.token),
  });
  assert.equal(crossDl.status, 403);

  // 合法 Token 下载成功
  const okDl = await apiFetch(`/api/holes/${holeId}/files/${pngMsg.id}`, {
    headers: authHeaders(token),
  });
  assert.equal(okDl.status, 200);
  assert.equal(okDl.headers.get('content-type'), 'image/png');
  assert.equal(okDl.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(okDl.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.deepEqual(new Uint8Array(await okDl.arrayBuffer()), pngBytes);
});

test('4. Durable Object WebSocket（一次性 ticket 拒绝复用、hello/joined/left、ping/pong、signal、msg.new）', async () => {
  const { holeId, token } = await enter('ws.do.1');
  const wsBase = String(baseUrl).replace(/^http/, 'ws').replace(/\/$/, '');

  // 申请一次性 ticket
  const t1Res = await apiFetch('/api/ws-ticket', {
    method: 'POST',
    headers: authHeaders(token),
  });
  assert.equal(t1Res.status, 200);
  const { ticket: ticket1, expiresIn } = await t1Res.json();
  assert.equal(expiresIn, 30);

  const clientA = await openWs(`${wsBase}/ws?ticket=${encodeURIComponent(ticket1)}&peerId=peer-a&tag=Alice`);
  const helloA = await clientA.waitFor((m) => m.type === 'hello');
  assert.equal(helloA.selfPeerId, 'peer-a');
  assert.equal(helloA.onlineCount, 1);

  // 复用同一 ticket 必须被拒绝（WebSocket 握手失败，不触发 open）
  const reusedRejected = await new Promise((resolve) => {
    const ws = new WebSocket(`${wsBase}/ws?ticket=${encodeURIComponent(ticket1)}&peerId=peer-x&tag=Evil`);
    ws.addEventListener('open', () => {
      ws.close();
      resolve(false);
    });
    ws.addEventListener('error', () => resolve(true));
  });
  assert.equal(reusedRejected, true, 'Reused WS ticket must be rejected');

  // 第二人连接
  const t2Res = await apiFetch('/api/ws-ticket', {
    method: 'POST',
    headers: authHeaders(token),
  });
  const { ticket: ticket2 } = await t2Res.json();
  const clientB = await openWs(`${wsBase}/ws?ticket=${encodeURIComponent(ticket2)}&peerId=peer-b&tag=Bob`);
  await clientB.waitFor((m) => m.type === 'hello' && m.onlineCount === 2);
  const joinedA = await clientA.waitFor((m) => m.type === 'peer-joined' && m.peer?.peerId === 'peer-b');
  assert.equal(joinedA.onlineCount, 2);

  // ping / pong 自动回复
  clientA.ws.send('{"type":"ping"}');
  await clientA.waitFor((m) => m.type === 'pong');

  // 点对点 signal 转发
  clientA.ws.send(JSON.stringify({ type: 'signal', to: 'peer-b', data: { kind: 'offer', sdp: 'v=0' } }));
  const sigB = await clientB.waitFor((m) => m.type === 'signal' && m.from === 'peer-a');
  assert.equal(sigB.data.sdp, 'v=0');

  // HTTP 发消息 -> WS 广播 msg.new
  await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      kind: 'text',
      content: 'realtime-broadcast',
      meta: {},
      expireKey: '2h',
      peerId: 'peer-a',
      senderTag: 'Alice',
    }),
  });
  const newB = await clientB.waitFor(
    (m) => m.type === 'msg.new' && m.message?.content === 'realtime-broadcast',
  );
  assert.equal(newB.message.senderTag, 'Alice');

  // 离开广播 peer-left
  await clientB.close();
  const leftA = await clientA.waitFor((m) => m.type === 'peer-left' && m.peerId === 'peer-b');
  assert.equal(leftA.onlineCount, 1);
  await clientA.close();
});

test('5. 阅后即焚专项：未读永存、不泄露明文、禁止延期、并发原子拆封、WS 焚毁广播、50 条上限、Cron 不误删', async () => {
  const { holeId, token } = await enter('burn.e2e.1');
  const wsBase = String(baseUrl).replace(/^http/, 'ws').replace(/\/$/, '');

  // 建立监听连接
  const { ticket } = await (
    await apiFetch('/api/ws-ticket', { method: 'POST', headers: authHeaders(token) })
  ).json();
  const listener = await openWs(`${wsBase}/ws?ticket=${encodeURIComponent(ticket)}&peerId=listener-1&tag=Bob`);
  await listener.waitFor((m) => m.type === 'hello');

  // 发送默认未读永存 burn 消息
  const secretText = '这是一条绝密阅后即焚消息_SECRET_987654';
  const createRes = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      kind: 'burn',
      content: secretText,
      meta: {},
      expireKey: 'never',
      peerId: 'sender-1',
      senderTag: 'Alice',
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.expireAt, 0);
  assert.equal(created.content, '', 'HTTP create response must redact burn content');
  assert.equal(created.meta.neverExpire, true);

  // WS 广播也严禁泄露正文
  const wsNew = await listener.waitFor((m) => m.type === 'msg.new' && m.message?.id === created.id);
  assert.equal(wsNew.message.content, '', 'WS msg.new must redact burn content');

  // 列表接口也严禁泄露正文
  const listRes = await (
    await apiFetch(`/api/holes/${holeId}/messages`, { headers: authHeaders(token) })
  ).json();
  const listedBurn = listRes.messages.find((m) => m.id === created.id);
  assert.ok(listedBurn);
  assert.equal(listedBurn.content, '', 'List API must redact burn content');

  // 禁止延期
  const extBurn = await apiFetch(`/api/holes/${holeId}/messages/${created.id}/extend`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ expireKey: '1d' }),
  });
  assert.equal(extBurn.status, 400);

  // 构造一条普通已过期图片，检验 Cron 删除过期图片但不误删 expire_at = 0 的未读焚语
  const pngForm = new FormData();
  pngForm.append('file', new File([buildValidPngBytes()], 'exp.png', { type: 'image/png' }));
  pngForm.append('expireKey', '2h');
  const expImgRes = await apiFetch(`/api/holes/${holeId}/files`, {
    method: 'POST',
    headers: authHeaders(token),
    body: pngForm,
  });
  const expImg = await expImgRes.json();
  const dbRow = await env.DB.prepare('SELECT file_path FROM messages WHERE id = ?')
    .bind(expImg.id)
    .first();
  const past = Math.floor(Date.now() / 1000) - 60;
  await env.DB.prepare('UPDATE messages SET expire_at = ? WHERE id = ?')
    .bind(past, expImg.id)
    .run();
  assert.ok(await env.UPLOADS.head(dbRow.file_path));

  const cronRes = await worker.scheduled({ cron: '0 * * * *', scheduledTime: new Date() });
  assert.equal(cronRes.outcome, 'ok');

  // 过期图片 D1 与 R2 均被删除；未读焚语依然存在
  assert.equal(await env.UPLOADS.head(dbRow.file_path), null);
  const stillThere = await env.DB.prepare('SELECT id FROM messages WHERE id = ?')
    .bind(created.id)
    .first();
  assert.ok(stillThere, 'Cron must NOT delete unread burn message with expire_at = 0');

  // 并发两次 /burn-open，仅首次成功返回正文，第二次返回 404
  const [open1, open2] = await Promise.all([
    apiFetch(`/api/holes/${holeId}/messages/${created.id}/burn-open`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ senderTag: 'Bob' }),
    }),
    apiFetch(`/api/holes/${holeId}/messages/${created.id}/burn-open`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ senderTag: 'Carol' }),
    }),
  ]);
  const statuses = [open1.status, open2.status].sort((x, y) => x - y);
  assert.deepEqual(statuses, [200, 404]);
  const winner = open1.status === 200 ? open1 : open2;
  const winnerBody = await winner.json();
  assert.equal(winnerBody.content, secretText);

  // WS 收到 msg.burned 广播
  const burnedEv = await listener.waitFor((m) => m.type === 'msg.burned' && m.id === created.id);
  assert.ok(burnedEv.burnedAt > 0);
  await listener.close();

  // 单洞未拆封焚语上限 50 条拦截
  const capHole = await enter('burn.cap.50');
  for (let i = 1; i <= 50; i++) {
    const r = await apiFetch(`/api/holes/${capHole.holeId}/messages`, {
      method: 'POST',
      headers: authHeaders(capHole.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ kind: 'burn', content: `m-${i}`, expireKey: 'never' }),
    });
    assert.equal(r.status, 201, `Expected #${i} to succeed`);
  }
  const over = await apiFetch(`/api/holes/${capHole.holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(capHole.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ kind: 'burn', content: 'm-51', expireKey: 'never' }),
  });
  assert.equal(over.status, 400);
});

test('6. 手写阅后即焚专项：脱敏、1MB 大笔迹、格式校验、并发一次拆封返回 meta', async () => {
  const { holeId, token } = await enter('burn.ink.e2e');

  // 畸形笔迹拒绝
  const badJson = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      kind: 'burn',
      content: 'not-json',
      meta: { format: 'ink' },
      expireKey: 'never',
      peerId: 'ink-a',
      senderTag: 'Alice',
    }),
  });
  assert.equal(badJson.status, 400);

  // 越界坐标拒绝
  const badCoord = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      kind: 'burn',
      content: JSON.stringify({ v: 1, ar: 1, s: [[3, [9999, 10, 50, 0]]] }),
      meta: { format: 'ink' },
      expireKey: 'never',
      peerId: 'ink-a',
      senderTag: 'Alice',
    }),
  });
  assert.equal(badCoord.status, 400);

  // 普通文字仍受 6KB 限制（未带 format: 'ink'）
  const bigText = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      kind: 'burn',
      content: 'a'.repeat(7000),
      meta: {},
      expireKey: 'never',
      peerId: 'ink-a',
      senderTag: 'Alice',
    }),
  });
  assert.equal(bigText.status, 400);

  // 正常手写笔迹（含超过 6KB 的较大矢量笔迹，验证 1MB 上限生效）
  const pts = [100, 100, 50, 0];
  for (let i = 1; i < 1200; i++) {
    pts.push(i % 2 === 0 ? 1 : -1, 0, 50, 12);
  }
  const inkPayload = JSON.stringify({
    v: 1,
    ar: 1.5,
    s: [[3.2, pts], [2.8, [200, 200, 60, 100, 20, 10, 55, 16]]],
  });
  assert.ok(inkPayload.length > 6 * 1024, 'ink test payload should exceed 6KB text limit');

  const createRes = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      kind: 'burn',
      content: inkPayload,
      meta: { format: 'ink' },
      expireKey: 'never',
      peerId: 'ink-a',
      senderTag: 'Alice',
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.content, '', 'ink burn content must be redacted on create');
  assert.equal(created.meta.format, 'ink');
  assert.equal(created.meta.strokeCount, 2);
  assert.equal(created.meta.pointCount, 1202);

  // /api/config 暴露 1MB 手写上限
  const cfg = await (await apiFetch('/api/config')).json();
  assert.equal(cfg.maxBurnInkBytes, 1 * 1024 * 1024);

  // 并发拆封仅首次成功且返回 content 与 meta.format
  const [o1, o2] = await Promise.all([
    apiFetch(`/api/holes/${holeId}/messages/${created.id}/burn-open`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ senderTag: 'Bob' }),
    }),
    apiFetch(`/api/holes/${holeId}/messages/${created.id}/burn-open`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ senderTag: 'Carol' }),
    }),
  ]);
  const statuses = [o1.status, o2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 404]);
  const winner = o1.status === 200 ? o1 : o2;
  const body = await winner.json();
  assert.equal(body.content, inkPayload);
  assert.equal(body.meta.format, 'ink');
});

test('7. SPA 深链接刷新回退 (/hole/:holeId 与 /hole/:holeId/burn)', async () => {
  for (const route of ['/', '/hole/test-spa-id', '/hole/test-spa-id/burn']) {
    const res = await apiFetch(route, { headers: { Accept: 'text/html' } });
    assert.equal(res.status, 200, `SPA route failed: ${route}`);
    const html = await res.text();
    assert.match(html, /<div id="root"><\/div>/i);
  }
});

test('8. WebSocket 实时改名（peer-rename -> peer-updated、清洗与新成员 hello 同步）', async () => {
  const { token } = await enter('ws.rename.1');
  const wsBase = String(baseUrl).replace(/^http/, 'ws').replace(/\/$/, '');

  async function issueTicket() {
    const res = await apiFetch('/api/ws-ticket', {
      method: 'POST',
      headers: authHeaders(token),
    });
    assert.equal(res.status, 200);
    const { ticket } = await res.json();
    return ticket;
  }

  const clientA = await openWs(
    `${wsBase}/ws?ticket=${encodeURIComponent(await issueTicket())}&peerId=ren-a&tag=OldA`,
  );
  await clientA.waitFor((m) => m.type === 'hello');

  const clientB = await openWs(
    `${wsBase}/ws?ticket=${encodeURIComponent(await issueTicket())}&peerId=ren-b&tag=Bob`,
  );
  await clientB.waitFor((m) => m.type === 'hello' && m.onlineCount === 2);

  // 客户端 A 发送包含控制字符和首尾空白的新昵称
  clientA.ws.send(JSON.stringify({ type: 'peer-rename', tag: '  新昵称\r\n\0测试  ' }));

  const updatedB = await clientB.waitFor(
    (m) => m.type === 'peer-updated' && m.peer?.peerId === 'ren-a',
  );
  assert.equal(updatedB.peer.tag, '新昵称测试');

  const updatedA = await clientA.waitFor(
    (m) => m.type === 'peer-updated' && m.peer?.peerId === 'ren-a',
  );
  assert.equal(updatedA.peer.tag, '新昵称测试');

  // 新加入的客户端 C 在 hello.peers 中应直接看到客户端 A 的新昵称
  const clientC = await openWs(
    `${wsBase}/ws?ticket=${encodeURIComponent(await issueTicket())}&peerId=ren-c&tag=Carol`,
  );
  const helloC = await clientC.waitFor((m) => m.type === 'hello' && m.onlineCount === 3);
  const peerAInHello = helloC.peers.find((p) => p.peerId === 'ren-a');
  assert.ok(peerAInHello, 'client A must appear in hello.peers');
  assert.equal(peerAInHello.tag, '新昵称测试');

  await Promise.all([clientA.close(), clientB.close(), clientC.close()]);
});

test('9. 定时清理超过 100 条过期消息不触发 D1 参数上限', async () => {
  const { holeId } = await enter('cleanup.over.100');
  const now = Math.floor(Date.now() / 1000);
  const past = now - 120;
  const future = now + 3600;

  const insertStmt = env.DB.prepare(
    `INSERT INTO messages
     (hole_id, kind, content, meta, file_path, file_size, sender_tag, peer_id, created_at, expire_at)
     VALUES (?, ?, ?, '{}', '', 0, 'tester', '', ?, ?)`,
  );

  // 写入 125 条已过期消息（超过 D1 单条 SQL 100 参数硬上限），再加 1 条未过期消息和 1 条未读焚语
  const stmts = [];
  for (let i = 0; i < 125; i++) {
    stmts.push(insertStmt.bind(holeId, 'text', `expired-${i}`, past - 60, past));
  }
  stmts.push(insertStmt.bind(holeId, 'text', 'still-active', now, future));
  stmts.push(insertStmt.bind(holeId, 'burn', 'unread-burn', now, 0));
  await env.DB.batch(stmts);

  const cronRes = await worker.scheduled({ cron: '0 * * * *', scheduledTime: new Date() });
  assert.equal(cronRes.outcome, 'ok');

  const remaining = await env.DB.prepare(
    'SELECT kind, content, expire_at FROM messages WHERE hole_id = ? ORDER BY id',
  )
    .bind(holeId)
    .all();
  assert.equal(remaining.results.length, 2);
  assert.deepEqual(
    remaining.results.map((r) => r.content),
    ['still-active', 'unread-burn'],
  );
});

test('10. p2p-bind 同步更新并广播 senderTag，/api/stats 启用短时缓存', async () => {
  const { holeId, token } = await enter('p2p.bind.senderTag');
  const wsBase = String(baseUrl).replace(/^http/, 'ws').replace(/\/$/, '');

  const ticketRes = await apiFetch('/api/ws-ticket', {
    method: 'POST',
    headers: authHeaders(token),
  });
  assert.equal(ticketRes.status, 200);
  const { ticket } = await ticketRes.json();

  const listener = await openWs(
    `${wsBase}/ws?ticket=${encodeURIComponent(ticket)}&peerId=p2p-watch&tag=Watcher`,
  );
  await listener.waitFor((m) => m.type === 'hello');

  const fileId = crypto.randomUUID();
  const initialPeerId = crypto.randomUUID();
  const nextPeerId = crypto.randomUUID();

  const createRes = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      kind: 'p2p_file',
      content: 'archive.zip',
      meta: { fileId, size: 1024, mime: 'application/zip' },
      expireKey: '2h',
      peerId: initialPeerId,
      senderTag: 'OldSender',
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();

  const bindRes = await apiFetch(`/api/holes/${holeId}/messages/${created.id}/p2p-bind`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ peerId: nextPeerId, senderTag: '  NewSender\r\n  ' }),
  });
  assert.equal(bindRes.status, 200);
  const bindBody = await bindRes.json();
  assert.deepEqual(bindBody, {
    id: created.id,
    peerId: nextPeerId,
    senderTag: 'NewSender',
  });

  const updateEv = await listener.waitFor(
    (m) => m.type === 'msg.update' && m.id === created.id,
  );
  assert.equal(updateEv.peerId, nextPeerId);
  assert.equal(updateEv.senderTag, 'NewSender');
  await listener.close();

  // 验证 /api/stats 返回缓存响应头且短时间内命中缓存
  const stats1 = await apiFetch('/api/stats');
  assert.equal(stats1.status, 200);
  assert.equal(stats1.headers.get('cache-control'), 'public, max-age=60');
  const body1 = await stats1.json();
  assert.ok(typeof body1.holes === 'number' && typeof body1.messages === 'number');

  // 紧接着新增一条消息，60 秒内再次请求 /api/stats 应命中缓存，不重复全表扫描
  const extraMsg = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ kind: 'text', content: 'after-stats', expireKey: '2h' }),
  });
  assert.equal(extraMsg.status, 201);

  const stats2 = await apiFetch('/api/stats?bypass=1');
  assert.equal(stats2.status, 200);
  assert.equal(stats2.headers.get('cache-control'), 'public, max-age=60');
  const body2 = await stats2.json();
  assert.deepEqual(body2, body1);
});

test('11. /api/health 与静态生态元数据（version.json / manifest.json / robots.txt / app-build）', async () => {
  const healthGet = await apiFetch('/api/health');
  assert.equal(healthGet.status, 200);
  assert.equal(healthGet.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await healthGet.json(), { status: 'ok', service: 'kouling' });

  const healthHead = await apiFetch('/api/health', { method: 'HEAD' });
  assert.equal(healthHead.status, 200);

  const versionRes = await apiFetch('/version.json');
  assert.equal(versionRes.status, 200);
  const versionData = await versionRes.json();
  assert.equal(versionData.app, 'kouling');
  assert.ok(typeof versionData.build === 'string' && versionData.build.length > 0);

  const manifestRes = await apiFetch('/manifest.json');
  assert.equal(manifestRes.status, 200);
  const manifestData = await manifestRes.json();
  assert.equal(manifestData.short_name, '口令树洞');

  const robotsRes = await apiFetch('/robots.txt');
  assert.equal(robotsRes.status, 200);
  assert.match(await robotsRes.text(), /Disallow:\s*\/hole\//);

  const homeRes = await apiFetch('/', { headers: { Accept: 'text/html' } });
  assert.equal(homeRes.status, 200);
  const html = await homeRes.text();
  assert.match(html, /<meta name="app-build" content="[^"]+"/);
  assert.doesNotMatch(html, /__APP_BUILD__/);
  assert.match(html, /loongclan\.xyz\/js\/dock\.js/);
  assert.match(html, /data-app-id="kouling"/);
  assert.match(html, /data-floating="false"/);
});
