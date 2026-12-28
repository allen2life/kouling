import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_DIR = path.resolve(__dirname, '..');
const MIGRATION_SQL = fs.readFileSync(
  path.join(WORKER_DIR, 'migrations', '0001_init.sql'),
  'utf8'
);

const server = createTestHarness({
  root: WORKER_DIR,
  workers: [
    {
      configPath: './wrangler.example.jsonc',
      vars: {
        CORS_ORIGINS: 'https://example.com,http://localhost:3000',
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

async function applyMigrationSql(db, sqlText) {
  const statements = sqlText
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await db.prepare(stmt).run();
  }
}

function buildValidPngBytes() {
  // 最小合法 1x1 透明 PNG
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
  // GIF89a header (6) + LSD (7, no GCT) + N minimal frames + trailer (0x3B)
  const header = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
    0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, // 1x1, no GCT
  ];
  // 1 frame: 0x2C + 9 bytes descriptor + LZW min code size (2) + 1 subblock(1 byte) + 0x00 terminator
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
  out[offset] = 0x3b; // Trailer
  return out;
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

test('1. 建洞、重名口令冲突、随机口令、口令校验与查询树洞信息', async () => {
  // CORS 预检请求
  const preflight = await apiFetch('/api/holes', {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:3000' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:3000');

  // 创建带指定口令的树洞
  const createRes = await apiFetch('/api/holes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify({ name: '测试树洞', pwd: 'aa.bb.cc' }),
  });
  assert.equal(createRes.status, 200);
  assert.equal(createRes.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  assert.equal(createRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(createRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(createRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(createRes.headers.get('cross-origin-resource-policy'), 'same-site');

  const created = await createRes.json();
  assert.ok(created.hole_id);
  assert.equal(created.pwd, 'aa.bb.cc');

  // 重复口令冲突
  const dupRes = await apiFetch('/api/holes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '冲突树洞', pwd: 'aa.bb.cc' }),
  });
  assert.equal(dupRes.status, 400);
  const dupBody = await dupRes.json();
  assert.equal(dupBody.error, '口令已被使用');

  // 省略口令自动生成
  const autoRes = await apiFetch('/api/holes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '随机树洞' }),
  });
  assert.equal(autoRes.status, 200);
  const autoBody = await autoRes.json();
  assert.match(autoBody.pwd, /^[a-z0-9]{2,4}\.[a-z0-9]{2,4}\.[a-z0-9]{2,4}$/);

  // 口令校验成功 & 失败
  const verifyOk = await apiFetch('/api/holes/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwd: 'aa.bb.cc' }),
  });
  assert.equal(verifyOk.status, 200);
  const holeInfo = await verifyOk.json();
  assert.equal(holeInfo.id, created.hole_id);
  assert.equal(holeInfo.name, '测试树洞');

  const verifyMiss = await apiFetch('/api/holes/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pwd: 'no.su.ch' }),
  });
  assert.equal(verifyMiss.status, 404);

  // GET /api/holes/:holeId
  const getHoleRes = await apiFetch(`/api/holes/${created.hole_id}`);
  assert.equal(getHoleRes.status, 200);
  const fetchedHole = await getHoleRes.json();
  assert.equal(fetchedHole.pwd, 'aa.bb.cc');
});

test('2. 发消息、6KB 限制、同秒复合游标翻页（beforeId / lastId）与 4 种排序', async () => {
  const createRes = await apiFetch('/api/holes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '分页测试', pwd: 'pg.1.test' }),
  });
  const { hole_id: holeId } = await createRes.json();

  // 超过 6KB UTF-8 拒绝 (413)
  const tooLong = '中'.repeat(2049); // 2049 * 3 = 6147 > 6144
  const tooLongRes = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: tooLong, type: 'text', expire_in: 1 }),
  });
  assert.equal(tooLongRes.status, 413);

  // 连续写入 5 条消息，然后把它们全部对齐到同一秒 created_at 以测试同秒 (created_at, rowid) 翻页不漏消息
  const ids = [];
  for (let i = 1; i <= 5; i++) {
    const res = await apiFetch(`/api/holes/${holeId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: `msg-${i}`,
        type: i % 2 === 0 ? 'code' : 'text',
        expire_in: i,
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    ids.push(body.message_id);
  }

  const fixedNow = Math.floor(Date.now() / 1000);
  await env.DB.prepare('UPDATE messages SET created_at = ? WHERE hole_id = ?')
    .bind(fixedNow, holeId)
    .run();

  // created_desc + beforeId 翻页，每页 2 条，不重不漏拿到全部 5 条
  const seenDesc = [];
  let beforeId = null;
  while (true) {
    const qs = new URLSearchParams({ sort: 'created_desc', limit: '2' });
    if (beforeId) qs.set('beforeId', beforeId);
    const res = await apiFetch(`/api/holes/${holeId}/messages?${qs}`);
    assert.equal(res.status, 200);
    const page = await res.json();
    for (const m of page.messages) seenDesc.push(m.content);
    if (!page.has_more) break;
    beforeId = page.messages[page.messages.length - 1].id;
  }
  assert.deepEqual(seenDesc, ['msg-5', 'msg-4', 'msg-3', 'msg-2', 'msg-1']);

  // created_asc + lastId 翻页，从第 2 条之后应拿到 3, 4, 5
  const afterRes = await apiFetch(
    `/api/holes/${holeId}/messages?sort=created_asc&lastId=${ids[1]}&limit=10`
  );
  assert.equal(afterRes.status, 200);
  const afterBody = await afterRes.json();
  assert.deepEqual(
    afterBody.messages.map((m) => m.content),
    ['msg-3', 'msg-4', 'msg-5']
  );

  // 验证 expire_asc 和 expire_desc 排序
  const expAscRes = await apiFetch(`/api/holes/${holeId}/messages?sort=expire_asc&limit=5`);
  assert.equal(expAscRes.status, 200);
  const expAsc = await expAscRes.json();
  assert.deepEqual(
    expAsc.messages.map((m) => m.content),
    ['msg-1', 'msg-2', 'msg-3', 'msg-4', 'msg-5']
  );

  const expDescRes = await apiFetch(`/api/holes/${holeId}/messages?sort=expire_desc&limit=5`);
  assert.equal(expDescRes.status, 200);
  const expDesc = await expDescRes.json();
  assert.deepEqual(
    expDesc.messages.map((m) => m.content),
    ['msg-5', 'msg-4', 'msg-3', 'msg-2', 'msg-1']
  );
});

test('3. 续期规则、30 天上限截断与禁止复活已过期消息', async () => {
  const createRes = await apiFetch('/api/holes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '续期测试', pwd: 'ex.p.1' }),
  });
  const { hole_id: holeId } = await createRes.json();

  const msgRes = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'renew-me', type: 'text', expire_in: 1 }),
  });
  const { message_id: msgId } = await msgRes.json();

  // 先续期 30 天档位（expire_in=6），应被截断在 created_at + 30天
  const renew1 = await apiFetch(`/api/holes/${holeId}/messages/${msgId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expire_in: 6 }),
  });
  assert.equal(renew1.status, 200);
  const r1 = await renew1.json();
  assert.equal(r1.success, true);
  assert.ok(typeof r1.expire_at === 'number');

  // 再次续期应返回 400（已达最长有效期上限（30天））
  const renew2 = await apiFetch(`/api/holes/${holeId}/messages/${msgId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expire_in: 1 }),
  });
  assert.equal(renew2.status, 400);
  const r2 = await renew2.json();
  assert.match(r2.error, /最长有效期上限/);

  // 制造一条已过期消息，禁止复活
  const msg2Res = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'expired-msg', type: 'text', expire_in: 1 }),
  });
  const { message_id: expiredMsgId } = await msg2Res.json();
  const past = Math.floor(Date.now() / 1000) - 60;
  await env.DB.prepare('UPDATE messages SET expire_at = ? WHERE id = ?')
    .bind(past, expiredMsgId)
    .run();

  const reviveRes = await apiFetch(`/api/holes/${holeId}/messages/${expiredMsgId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expire_in: 3 }),
  });
  assert.equal(reviveRes.status, 400);
  const reviveBody = await reviveRes.json();
  assert.match(reviveBody.error, /已过期/);
});

test('4. 图片上传、魔数伪造拦截、GIF 帧数限制与下载安全响应头', async () => {
  const createRes = await apiFetch('/api/holes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '图片测试', pwd: 'im.g.1' }),
  });
  const { hole_id: holeId } = await createRes.json();

  // 伪造 PNG（文本内容伪装 .png）应被魔数校验拦截
  const fakePngForm = new FormData();
  fakePngForm.append(
    'image',
    new File([new TextEncoder().encode('<script>alert(1)</script>')], 'fake.png', {
      type: 'image/png',
    })
  );
  const fakeRes = await apiFetch(`/api/holes/${holeId}/images`, {
    method: 'POST',
    body: fakePngForm,
  });
  assert.equal(fakeRes.status, 400);

  // 超过 300 帧的 GIF 应被拦截
  const bigGifForm = new FormData();
  bigGifForm.append(
    'image',
    new File([buildSyntheticGifBytes(301)], 'too_many.gif', { type: 'image/gif' })
  );
  const bigGifRes = await apiFetch(`/api/holes/${holeId}/images`, {
    method: 'POST',
    body: bigGifForm,
  });
  assert.equal(bigGifRes.status, 400);

  // 2 帧合法 GIF 应上传成功
  const okGifForm = new FormData();
  okGifForm.append(
    'image',
    new File([buildSyntheticGifBytes(2)], 'anim.gif', { type: 'image/gif' })
  );
  const okGifRes = await apiFetch(`/api/holes/${holeId}/images`, {
    method: 'POST',
    body: okGifForm,
  });
  assert.equal(okGifRes.status, 200);

  // 合法 PNG 上传成功并可通过 /uploads/images/* 访问
  const pngBytes = buildValidPngBytes();
  const okPngForm = new FormData();
  okPngForm.append('image', new File([pngBytes], 'valid.png', { type: 'image/png' }));
  const okPngRes = await apiFetch(`/api/holes/${holeId}/images`, {
    method: 'POST',
    body: okPngForm,
  });
  assert.equal(okPngRes.status, 200);
  const uploadedPng = await okPngRes.json();
  assert.match(uploadedPng.file_path, new RegExp(`^/uploads/images/${holeId}/[0-9a-f]{24}\\.png$`));

  const imgDownloadRes = await apiFetch(uploadedPng.file_path);
  assert.equal(imgDownloadRes.status, 200);
  assert.equal(imgDownloadRes.headers.get('content-type'), 'image/png');
  assert.equal(imgDownloadRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(imgDownloadRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(imgDownloadRes.headers.get('cache-control'), 'private, max-age=300');
  const downloadedBytes = new Uint8Array(await imgDownloadRes.arrayBuffer());
  assert.deepEqual(downloadedBytes, pngBytes);
});

test('5. 文件上传（代码后缀改 .txt + 中文展示名 + 附件下载头）、路径穿越防护与过期后 404', async () => {
  const createRes = await apiFetch('/api/holes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '文件测试', pwd: 'fi.le.1' }),
  });
  const { hole_id: holeId } = await createRes.json();

  // 上传含中文名的 HTML 代码文件，R2 key 必须改为 .txt，下载头为 attachment + 原文件名
  const fileContent = '<html><body><script>alert(1)</script></body></html>';
  const fileForm = new FormData();
  fileForm.append(
    'file',
    new File([new TextEncoder().encode(fileContent)], '测试页面.html', { type: 'text/html' })
  );
  const uploadRes = await apiFetch(`/api/holes/${holeId}/files`, {
    method: 'POST',
    body: fileForm,
  });
  assert.equal(uploadRes.status, 200);
  const uploaded = await uploadRes.json();
  assert.match(uploaded.file_path, new RegExp(`^/uploads/files/${holeId}/[0-9a-f]{24}\\.txt$`));

  // 下载验证安全响应头与中文文件名
  const dlRes = await apiFetch(uploaded.file_path);
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.headers.get('content-type'), 'application/octet-stream');
  assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(dlRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(dlRes.headers.get('cache-control'), 'private, max-age=300');
  const cd = dlRes.headers.get('content-disposition') ?? '';
  assert.ok(cd.startsWith('attachment;'), `Expected attachment disposition, got: ${cd}`);
  assert.ok(
    cd.includes(encodeURIComponent('测试页面.html')),
    `Expected UTF-8 encoded Chinese filename in Content-Disposition, got: ${cd}`
  );
  assert.equal(await dlRes.text(), fileContent);

  // 路径穿越尝试返回 404
  const traversalRes = await apiFetch('/uploads/..%2F..%2Fetc%2Fpasswd');
  assert.equal(traversalRes.status, 404);

  // 过期后 /uploads/* 必须返回 404（即便 Cron 尚未运行）
  const past = Math.floor(Date.now() / 1000) - 30;
  await env.DB.prepare('UPDATE messages SET expire_at = ? WHERE id = ?')
    .bind(past, uploaded.message_id)
    .run();

  const expiredDlRes = await apiFetch(uploaded.file_path);
  assert.equal(expiredDlRes.status, 404);
});

test('6. Cron 清理过期消息、删除 R2 对象、重算统计及零有效消息防死锁', async () => {
  const createRes = await apiFetch('/api/holes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '清理测试', pwd: 'cr.on.1' }),
  });
  const { hole_id: holeId } = await createRes.json();

  // 发一条有效中文消息（'你好世界' = 12 UTF-8 字节）
  const keepRes = await apiFetch(`/api/holes/${holeId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '你好世界', type: 'text', expire_in: 3 }),
  });
  assert.equal(keepRes.status, 200);

  // 上传一个未过期图片（验证 Cron 不会误删有效 R2 文件）
  const pngBytes = buildValidPngBytes();
  const keepImgForm = new FormData();
  keepImgForm.append('image', new File([pngBytes], 'keep.png', { type: 'image/png' }));
  const keepImgRes = await apiFetch(`/api/holes/${holeId}/images`, {
    method: 'POST',
    body: keepImgForm,
  });
  assert.equal(keepImgRes.status, 200);
  const keepImg = await keepImgRes.json();
  const keepImgKey = keepImg.file_path.replace(/^\/uploads\//, '');

  // 上传一个即将过期的文件（100 字节）
  const payload = new Uint8Array(100).fill(65);
  const fileForm = new FormData();
  fileForm.append('file', new File([payload], 'expire.txt', { type: 'text/plain' }));
  const expFileRes = await apiFetch(`/api/holes/${holeId}/files`, {
    method: 'POST',
    body: fileForm,
  });
  assert.equal(expFileRes.status, 200);
  const expFile = await expFileRes.json();
  const expFileKey = expFile.file_path.replace(/^\/uploads\//, '');

  // 确认清理前 R2 对象存在
  assert.ok(await env.UPLOADS.head(expFileKey), 'Expired file should exist in R2 before cron');

  // 标记文件消息过期，并人为制造统计漂移，检验 Cron 是否能清理并精确重算
  const past = Math.floor(Date.now() / 1000) - 120;
  await env.DB.prepare('UPDATE messages SET expire_at = ? WHERE id = ?')
    .bind(past, expFile.message_id)
    .run();
  await env.DB.prepare('UPDATE holes SET valid_messages = 99, valid_bytes = 99999999 WHERE id = ?')
    .bind(holeId)
    .run();

  // 直接触发 Worker scheduled 事件（与 Cloudflare 线上 Cron 触发机制一致）
  const scheduledResult = await worker.scheduled({
    cron: '0 * * * *',
    scheduledTime: new Date(),
  });
  assert.equal(scheduledResult.outcome, 'ok');

  // 验证过期消息已从 D1 删除，且对应 R2 对象已被清理，未过期图片保留
  const remain = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM messages WHERE id = ?')
    .bind(expFile.message_id)
    .first();
  assert.equal(Number(remain.cnt), 0);
  assert.equal(await env.UPLOADS.head(expFileKey), null, 'Expired file should be deleted from R2');
  assert.ok(await env.UPLOADS.head(keepImgKey), 'Active image should remain in R2');

  // 验证重算结果：剩 2 条有效消息（中文 12 字节 + PNG 字节数）
  const holeAfterRes = await apiFetch(`/api/holes/${holeId}`);
  assert.equal(holeAfterRes.status, 200);
  const holeAfter = await holeAfterRes.json();
  assert.equal(holeAfter.valid_messages, 2);
  assert.equal(holeAfter.valid_bytes, 12 + pngBytes.byteLength);

  // 验证无有效消息时不会因脏 valid_bytes 导致 100MB 配额死锁
  const lockCreate = await apiFetch('/api/holes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '防死锁', pwd: 'un.lk.1' }),
  });
  const { hole_id: unlockHoleId } = await lockCreate.json();
  await env.DB.prepare('UPDATE holes SET valid_bytes = 104857600 WHERE id = ?')
    .bind(unlockHoleId)
    .run();
  const sendAfterUnlock = await apiFetch(`/api/holes/${unlockHoleId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'still-works', type: 'text', expire_in: 1 }),
  });
  assert.equal(sendAfterUnlock.status, 200);
});

test('7. SPA 静态托管与深链接刷新 (/hole/:holeId) 及 .assetsignore 排除 .psd', async () => {
  // 首页返回 SPA HTML
  const homeRes = await apiFetch('/', {
    headers: { Accept: 'text/html' },
  });
  assert.equal(homeRes.status, 200);
  const homeHtml = await homeRes.text();
  assert.match(homeHtml, /<div id="root"><\/div>/i);

  // 直接访问 /hole/any-id 刷新仍返回 index.html
  const spaRes = await apiFetch('/hole/test-spa-refresh-123', {
    headers: { Accept: 'text/html' },
  });
  assert.equal(spaRes.status, 200);
  const spaHtml = await spaRes.text();
  assert.match(spaHtml, /<div id="root"><\/div>/i);

  // .assetsignore 应排除 .psd（不应返回 Adobe Photoshop 8BPS 二进制文件）
  const psdRes = await apiFetch('/background.psd');
  const psdBytes = new Uint8Array(await psdRes.arrayBuffer());
  const magic = String.fromCharCode(...psdBytes.slice(0, 4));
  assert.notEqual(magic, '8BPS', 'background.psd should be ignored by .assetsignore');
});
