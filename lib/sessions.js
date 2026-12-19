// Session manager: one WhatsApp session per slot, backed by the relay's session backups.
import { WaSession } from './wa.js';

export class Sessions {
  constructor({ max = 3, log = console.log, backup } = {}) {
    this.max = max;
    this.log = log;
    this.slots = new Map();
    this.backup = backup || null; // { push(id, files), pull(id), registry() }
  }

  ids() { return [...this.slots.keys()]; }

  async create(id) {
    if (this.slots.has(id)) return { status: 200, body: { ok: true, existed: true } };
    if (this.slots.size >= this.max) return { status: 409, body: { error: 'number limit reached' } };
    const s = new WaSession(id, { log: this.log, onBackup: (sid) => this.backupOne(sid) });
    this.slots.set(id, s);
    try { await s.start(); } catch (e) { return { status: 502, body: { error: String((e && e.message) || e) } }; }
    return { status: 200, body: { ok: true, id } };
  }

  async status(id) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    return { status: 200, body: await s.status() };
  }

  async qr(id) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    if (!s.qrPng) return { status: 409, body: { error: 'qr not ready' } };
    return { status: 200, contentType: 'image/png', body: s.qrPng };
  }

  async setProfileName(id, name) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    return s.setProfileName(name);
  }

  async send(id, payload) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    return s.send(payload || {});
  }

  async action(id, kind) {
    const s = this.slots.get(id);
    if (!s) return { status: 404, body: { error: 'session not found' } };
    if (kind === 'logout') { await s.logout(); this.slots.delete(id); return { status: 200, body: { ok: true } }; }
    if (kind === 'reset') { await s.reset(); this.slots.delete(id); return { status: 200, body: { ok: true } }; }
    await s.reconnect();
    return { status: 200, body: { ok: true } };
  }

  async backupOne(id) {
    if (!this.backup) return;
    const s = this.slots.get(id);
    if (!s) return;
    try { await this.backup.push(id, await s.exportFiles()); } catch { this.log('[backup] ' + id + ' failed'); }
  }

  async backupAll() {
    if (!this.backup) return;
    for (const [id, s] of this.slots) {
      try { await this.backup.push(id, await s.exportFiles()); } catch { this.log('[backup] ' + id + ' failed'); }
    }
  }

  async restoreAll() {
    if (!this.backup) return;
    let ids = [];
    try { ids = await this.backup.registry(); } catch { return; }
    for (const id of ids) {
      if (this.slots.has(id)) continue;
      try {
        const files = await this.backup.pull(id);
        if (!files || !Object.keys(files).length) {
          this.log('[restore] ' + id + ': no backup, starting fresh (QR)');
          await this.create(id);
          continue;
        }
        const s = new WaSession(id, { log: this.log, onBackup: (sid) => this.backupOne(sid) });
        await s.importFiles(files);
        this.slots.set(id, s);
        await s.start();
        this.log('[restore] ' + id + ' restored');
      } catch (e) { this.log('[restore] ' + id + ' failed: ' + String((e && e.message) || e)); }
    }
  }
}
