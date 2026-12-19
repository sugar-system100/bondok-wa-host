import http from 'node:http';
import { startBridge } from './lib/bridge.js';
import { Sessions } from './lib/sessions.js';

/* ---- حاجز أمان: Baileys بيرمي أخطاء غير ملتقطة (bad-request, retry receipts) وده
   كان بيوقّع السيرفر كله فيخرج 502 لكل الأوردرات. دلوقتي بنسجّلها ونكمّل. */
process.on('unhandledRejection', (e) => {
  console.log('[guard] unhandled rejection: ' + String((e && e.stack) || e).slice(0, 800));
});
process.on('uncaughtException', (e) => {
  console.log('[guard] uncaught exception: ' + String((e && e.stack) || e).slice(0, 800));
});

const PORT = Number(process.env.PORT || 3000);
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS || 3);
const RELAY_WS_URL = process.env.RELAY_WS_URL || '';
const RELAY_SECRET = process.env.RELAY_SECRET || '';
const RELAY_HTTP = RELAY_WS_URL.replace(/^ws/, 'http').replace(/\/relay-bridge$/, '');

const backup = {
  async registry() {
    const r = await fetch(RELAY_HTTP + '/backup/registry', { headers: { Authorization: 'Bearer ' + RELAY_SECRET } });
    if (!r.ok) return [];
    const j = await r.json();
    return Array.isArray(j.ids) ? j.ids : [];
  },
  async pull(id) {
    const r = await fetch(RELAY_HTTP + '/backup/' + id, { headers: { Authorization: 'Bearer ' + RELAY_SECRET } });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.files ? j.files : null;
  },
  async push(id, files) {
    await fetch(RELAY_HTTP + '/backup/' + id, {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + RELAY_SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ files }),
    });
  },
};

const sessions = new Sessions({ max: MAX_SESSIONS, backup });
const SAFE_ID = /^[a-z0-9][a-z0-9-]{2,35}$/;

const json = (status, body) => ({ status, contentType: 'application/json', body });

async function route(target, method, body) {
  const [pathOnly] = String(target || '').split('?');
  const parts = pathOnly.split('/').filter(Boolean);

  if (pathOnly === '/sessions') {
    if (method === 'GET') return json(200, { sessions: sessions.ids() });
    if (method === 'POST') {
      const id = body && body.id;
      if (!SAFE_ID.test(String(id || ''))) return json(400, { error: 'invalid id' });
      return json(200, (await sessions.create(id)).body);
    }
    return json(405, { error: 'method not allowed' });
  }

  if (parts[0] === 'sessions' && parts[1] && parts[2]) {
    const id = parts[1];
    if (!SAFE_ID.test(id)) return json(400, { error: 'invalid id' });
    const op = parts[2];
    if (op === 'status') return json(200, (await sessions.status(id)).body);
    if (op === 'qr.png') return sessions.qr(id);
    if (op === 'send' && method === 'POST') return sessions.send(id, body);
    if (op === 'profile' && method === 'POST') return sessions.setProfileName(id, body && body.name);
    if (op === 'reconnect' || op === 'logout' || op === 'reset') return json(200, (await sessions.action(id, op)).body);
    return json(404, { error: 'not found' });
  }

  if (pathOnly === '/metrics') return json(200, { sessions: sessions.ids(), max: MAX_SESSIONS });

  return json(404, { error: 'route not permitted' });
}

/* ---- restore session backups from the relay on boot, then keep them fresh ---- */
async function restoreBackups() {
  if (!RELAY_HTTP || !RELAY_SECRET) return;
  await sessions.restoreAll();
  setInterval(() => sessions.backupAll().catch(() => {}), 10 * 60 * 1000);
}

http.createServer((req, res) => {
  // كل المسارات ما عدا /health محتاجة مفتاح الخدمة — السيرفر على نت مفتوح
  const authed = RELAY_SECRET && (req.headers.authorization || '') === 'Bearer ' + RELAY_SECRET;
  if (req.url === '/health' || req.url === '/') {
    const p = sessions.slots.get('pilots');
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({
      ok: true,
      sessions: sessions.ids(),
      max: MAX_SESSIONS,
      pilots: p ? { state: p.state, number: p.number } : null,
      up: Math.round(process.uptime()),
    }));
  }
  if (!authed) {
    res.writeHead(401, { 'content-type': 'application/json' });
    return res.end('{"error":"unauthorized"}');
  }
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 2e6) req.destroy(); });
  req.on('end', async () => {
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    let out = { status: 500, body: { error: 'host error' } };
    try {
      out = await route(req.url, req.method, body);
    } catch (e) {
      out = { status: 502, body: { error: String((e && e.message) || e).slice(0, 200) } };
    }
    const buf = Buffer.isBuffer(out.body) ? out.body : Buffer.from(JSON.stringify(out.body ?? {}));
    res.writeHead(out.status, { 'content-type': out.contentType || 'application/json', 'cache-control': 'no-store' });
    res.end(buf);
  });
}).listen(PORT, () => console.log('[http] listening on ' + PORT));

if (RELAY_WS_URL && RELAY_SECRET) {
  startBridge({ url: RELAY_WS_URL, secret: RELAY_SECRET, onRequest: route });
} else {
  console.log('[bridge] not configured (RELAY_WS_URL / RELAY_SECRET missing)');
}
restoreBackups();
