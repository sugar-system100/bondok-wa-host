import http from 'node:http';
import { startBridge } from './lib/bridge.js';
import { Sessions } from './lib/sessions.js';

const PORT = Number(process.env.PORT || 3000);
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS || 3);
const RELAY_WS_URL = process.env.RELAY_WS_URL || '';
const RELAY_SECRET = process.env.RELAY_SECRET || '';
const RELAY_HTTP = RELAY_WS_URL.replace(/^ws/, 'http').replace(/\/relay-bridge$/, '');

const sessions = new Sessions({ max: MAX_SESSIONS });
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
      return json(200, sessions.create(id).body);
    }
    return json(405, { error: 'method not allowed' });
  }

  if (parts[0] === 'sessions' && parts[1] && parts[2]) {
    const id = parts[1];
    if (!SAFE_ID.test(id)) return json(400, { error: 'invalid id' });
    const op = parts[2];
    if (op === 'status') return json(200, sessions.status(id).body);
    if (op === 'qr.png') return sessions.qr(id);
    if (op === 'send' && method === 'POST') return sessions.send(id, body);
    if (op === 'reconnect' || op === 'logout' || op === 'reset') return json(200, sessions.action(id, op).body);
    return json(404, { error: 'not found' });
  }

  if (pathOnly === '/metrics') return json(200, { sessions: sessions.ids(), max: MAX_SESSIONS });

  return json(404, { error: 'route not permitted' });
}

/* ---- restore session backups from the relay on boot (no QR needed if a backup exists) ---- */
async function restoreBackups() {
  if (!RELAY_HTTP || !RELAY_SECRET) return;
  try {
    const reg = await fetch(RELAY_HTTP + '/backup/registry', { headers: { Authorization: 'Bearer ' + RELAY_SECRET } });
    if (!reg.ok) return console.log('[restore] registry unavailable: ' + reg.status);
    const { ids = [] } = await reg.json();
    for (const id of ids) {
      if (!SAFE_ID.test(id)) continue;
      // TODO(migration): GET /backup/<id>, write files into the session dir, start without QR.
      console.log('[restore] slot ' + id + ' known to the relay');
    }
  } catch (e) {
    console.log('[restore] failed: ' + String((e && e.message) || e));
  }
}

http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, sessions: sessions.ids(), max: MAX_SESSIONS }));
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"error":"not found"}');
}).listen(PORT, () => console.log('[http] listening on ' + PORT));

if (RELAY_WS_URL && RELAY_SECRET) {
  startBridge({ url: RELAY_WS_URL, secret: RELAY_SECRET, onRequest: route });
} else {
  console.log('[bridge] not configured (RELAY_WS_URL / RELAY_SECRET missing)');
}
restoreBackups();
