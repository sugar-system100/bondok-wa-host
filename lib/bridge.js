// Reverse bridge: the host dials OUT to the relay and answers requests over one socket.
import WebSocket from 'ws';

export function startBridge({ url, secret, onRequest, log = console.log }) {
  let ws = null;
  let retry = 0;
  let closedByUs = false;

  const connect = () => {
    ws = new WebSocket(url, { headers: { Authorization: 'Bearer ' + secret } });

    ws.on('open', () => {
      retry = 0;
      log('[bridge] connected');
    });

    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (!msg || msg.type !== 'request' || typeof msg.id !== 'string') return;
      let status = 500, contentType = 'application/json', body = Buffer.from('{"error":"host error"}');
      try {
        const out = await onRequest(msg.target, msg.method, msg.body);
        status = out.status;
        contentType = out.contentType || 'application/json';
        body = Buffer.isBuffer(out.body) ? out.body : Buffer.from(JSON.stringify(out.body ?? {}));
      } catch (e) {
        body = Buffer.from(JSON.stringify({ error: String((e && e.message) || e).slice(0, 200) }));
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'response', id: msg.id, status, contentType, body: body.toString('base64') }));
      }
    });

    const again = () => {
      if (closedByUs) return;
      retry += 1;
      const wait = Math.min(30000, 1000 * retry);
      log('[bridge] closed, reconnecting in ' + wait + 'ms');
      setTimeout(connect, wait);
    };
    ws.on('close', again);
    ws.on('error', (e) => log('[bridge] error ' + String((e && e.message) || e)));
  };

  connect();
  return { close() { closedByUs = true; try { ws && ws.close(); } catch {} } };
}
