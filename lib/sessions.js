// Session manager: one WhatsApp Web session per slot.
//
// The WhatsApp layer is intentionally isolated here. The migration path is to drop in the
// implementation that already runs on the old host (Baileys: useMultiFileAuthState +
// makeWASocket) without touching the bridge or the router.
//
// Contract used by the router (see docs/PROTOCOL.md):
//   create(id)                -> starts a session, begins emitting a QR
//   status(id)                -> { state, number, me }
//   qr(id)                    -> PNG buffer of the current QR
//   send(id, {to, text, image})
//   reconnect(id) / logout(id) / reset(id)
//   restoreFromBackups(...)   -> pulls /backup/<id> from the relay and starts without a QR

export class Sessions {
  constructor({ max = 3, log = console.log } = {}) {
    this.max = max;
    this.log = log;
    this.slots = new Map();
  }

  ids() { return [...this.slots.keys()]; }

  create(id) {
    if (this.slots.has(id)) return { status: 200, body: { ok: true, existed: true } };
    if (this.slots.size >= this.max) return { status: 409, body: { error: 'number limit reached' } };
    this.slots.set(id, { state: 'starting', number: '', qr: null, sock: null });
    // TODO(migration): start the WhatsApp socket here (Baileys), store it on the slot,
    // emit QR into slot.qr, set state to 'connected' on open.
    return { status: 200, body: { ok: true, id } };
  }

  status(id) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    return { status: 200, body: { state: s.state, number: s.number, me: s.me || null } };
  }

  qr(id) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    if (!s.qr) return { status: 409, body: { error: 'qr not ready' } };
    return { status: 200, contentType: 'image/png', body: s.qr };
  }

  async send(id, payload) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    if (s.state !== 'connected') return { status: 409, body: { error: 'session not connected' } };
    if (!payload || !payload.to) return { status: 400, body: { error: 'to required' } };
    // TODO(migration): sock.sendMessage(to, { text, image: Buffer.from(data,'base64') })
    return { status: 501, body: { error: 'not implemented' } };
  }

  action(id, kind) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    if (kind === 'logout' || kind === 'reset') { this.slots.delete(id); return { status: 200, body: { ok: true } }; }
    s.state = 'connecting';
    return { status: 200, body: { ok: true } };
  }
}
