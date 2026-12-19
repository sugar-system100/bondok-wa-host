// WhatsApp Web session (Baileys). One socket per slot, auth state on disk,
// QR as a PNG buffer, and session files mirrored to the relay as backups.
import fs from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';
import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';

const SESSION_ROOT = process.env.SESSION_DIR || path.join(process.cwd(), 'sessions');

export class WaSession {
  constructor(id, { onQr, onState, onBackup, log = console.log } = {}) {
    this.id = id;
    this.dir = path.join(SESSION_ROOT, id);
    this.sock = null;
    this.state = 'closed';
    this.number = '';
    this.qrPng = null;
    this.onQr = onQr || (() => {});
    this.onState = onState || (() => {});
    this.onBackup = onBackup || (() => {});
    this.lastBackup = 0;
    this.log = log;
    this.stopped = false;
    this.groups = new Map(); // jid -> name, collected from the session's own chats
    this.qrAt = 0;
    this.watchdog = null;
  }

  setState(s) {
    this.state = s;
    try { this.onState(this.id, s, this.number); } catch {}
  }

  // واتساب بيبدّل الـQR كل شوية. لو الكود بقاله أكتر من 45 ثانية ومااتصلناش،
  // معناها الجلسة علّقت — بنعيد تشغيلها بدل ما نفضل نعرض كود ميت.
  startWatchdog() {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => {
      if (this.stopped) return;
      if (this.state === 'qr' && this.qrAt && Date.now() - this.qrAt > 45000) {
        this.log('[wa:' + this.id + '] QR stale, restarting session');
        this.reconnect().catch(() => {});
      }
    }, 10000);
  }

  async start() {
    await fs.mkdir(this.dir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(this.dir);
    this.creds = state.creds;
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
    this.sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });

    this.sock.ev.on('creds.update', () => {
      saveCreds();
      // الريندرر بيمسح الملفات مع كل نشر، فبنرفع نسخة للريلاي بسرعة عشان الرقم ما يخرجش تاني
      if (Date.now() - this.lastBackup > 20000) {
        this.lastBackup = Date.now();
        Promise.resolve(this.onBackup(this.id)).catch(() => {});
      }
    });

    // نلمّ الجروبات اللي الجلسة شايفاها — دي الطريقة الوحيدة نعرف بيها عنوان جروب الطيارين،
    // لأن مسارات الريلاي مسموح فيها /status بس.
    const noteChats = (chats) => {
      for (const c of chats || []) {
        const id = c && (c.id || '');
        if (typeof id === 'string' && id.endsWith('@g.us')) this.groups.set(id, c.name || c.subject || '');
      }
    };
    this.sock.ev.on('chats.upsert', noteChats);
    this.sock.ev.on('chats.set', ({ chats }) => noteChats(chats));
    this.sock.ev.on('messaging-history.set', ({ chats }) => noteChats(chats));
    this.sock.ev.on('groups.upsert', (gs) => noteChats(gs));
    this.sock.ev.on('messages.upsert', (u) => {
      for (const m of (u && u.messages) || []) {
        const jid = m && m.key && (m.key.remoteJid || '');
        if (typeof jid === 'string' && jid.endsWith('@g.us')) {
          if (!this.groups.has(jid)) this.groups.set(jid, '');
        }
      }
    });
    this.sock.ev.on('groups.update', (gs) => noteChats(gs));
    this.sock.ev.on('connection.update', async (u) => {
      const { connection, lastDisconnect, qr } = u;
      if (qr) {
        try { this.qrPng = await QRCode.toBuffer(qr, { type: 'png', width: 512, margin: 1 }); } catch (e) { this.qrPng = null; }
        this.qrAt = Date.now();
        this.setState('qr');
      }
      if (connection === 'open') {
        this.qrPng = null;
        const id = this.sock && this.sock.user && this.sock.user.id ? String(this.sock.user.id) : '';
        this.number = id.split(':')[0].split('@')[0];
        this.setState('connected');
        this.log('[wa:' + this.id + '] connected as ' + this.number);
        this.lastBackup = Date.now();
        Promise.resolve(this.onBackup(this.id)).catch(() => {});
      }
      if (connection === 'close') {
        const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
          ? lastDisconnect.error.output.statusCode : 0;
        const loggedOut = code === DisconnectReason.loggedOut;
        this.setState(loggedOut ? 'logged_out' : 'closed');
        if (!this.stopped && !loggedOut) setTimeout(() => this.start().catch(() => {}), 3000);
      }
    });
  }

  async status() {
    let groupErr = '';
    if (this.sock && this.state === 'connected' && this.groups.size === 0) {
      try {
        const all = await Promise.race([
          this.sock.groupFetchAllParticipating(),
          new Promise((_, rej) => setTimeout(() => rej(new Error('group fetch timeout')), 12000)),
        ]);
        for (const [jid, g] of Object.entries(all || {})) this.groups.set(jid, (g && (g.subject || g.name)) || '');
      } catch (e) {
        groupErr = String((e && e.message) || e).slice(0, 120);
        this.log('[wa:' + this.id + '] group fetch failed: ' + groupErr);
      }
    }
    return {
      groupErr,
      state: this.state,
      qrAgeSec: this.qrAt ? Math.round((Date.now() - this.qrAt) / 1000) : null,
      number: this.number,
      name: (this.creds && this.creds.me && this.creds.me.name) || '',
      me: this.sock && this.sock.user ? { id: this.sock.user.id } : null,
      groups: [...this.groups.entries()].slice(0, 60).map(([jid, name]) => ({ jid, name })),
    };
  }

  // تغيير اسم البروفايل (اسم البوش) للرقم — بيرجع رد واتساب نفسه،
  // وبعدها بنقرا الاسم اللي اتخزن في الكريدز عشان نتأكد إنه اتغيّر فعلاً
  async setProfileName(raw) {
    const name = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 25);
    if (!name) return { status: 400, body: { error: 'الاسم فاضي' } };
    if (!this.sock || this.state !== 'connected') return { status: 409, body: { error: 'session not connected' } };
    try {
      const ok = await this.sock.updateProfileName(name);
      await new Promise((r) => setTimeout(r, 2000));
      const now = (this.creds && this.creds.me && this.creds.me.name) || '';
      return { status: 200, body: { ok: !!ok, requested: name, name: now, matched: now === name } };
    } catch (e) {
      return { status: 502, body: { error: String((e && e.message) || e).slice(0, 200) } };
    }
  }

  async send({ to, text, image }) {
    if (!this.sock || this.state !== 'connected') return { status: 409, body: { error: 'session not connected' } };
    const jid = String(to).includes('@') ? String(to) : String(to).replace(/\D/g, '') + '@s.whatsapp.net';
    try {
      if (image && image.data) {
        await this.sock.sendMessage(jid, { image: Buffer.from(image.data, 'base64'), caption: text || '' });
      } else {
        await this.sock.sendMessage(jid, { text: text || '' });
      }
      return { status: 200, body: { ok: true } };
    } catch (e) {
      return { status: 502, body: { error: String((e && e.message) || e).slice(0, 200) } };
    }
  }

  async logout() {
    this.stopped = true;
    try { if (this.sock) await this.sock.logout(); } catch {}
    await fs.rm(this.dir, { recursive: true, force: true }).catch(() => {});
    this.setState('logged_out');
  }

  async reset() {
    this.stopped = true;
    try { if (this.sock) this.sock.end(undefined); } catch {}
    await fs.rm(this.dir, { recursive: true, force: true }).catch(() => {});
    this.qrPng = null;
    this.setState('closed');
  }

  async reconnect() {
    this.stopped = true;
    try { if (this.sock) this.sock.end(undefined); } catch {}
    this.stopped = false;
    this.setState('connecting');
    await this.start();
  }

  // ---- backups: the relay stores the auth state so a restart needs no QR ----
  async exportFiles() {
    const out = {};
    try {
      const names = await fs.readdir(this.dir);
      for (const n of names) {
        if (!n.endsWith('.json')) continue;
        out[n] = (await fs.readFile(path.join(this.dir, n))).toString('base64');
      }
    } catch {}
    return out;
  }

  async importFiles(files) {
    await fs.mkdir(this.dir, { recursive: true });
    for (const [n, val] of Object.entries(files || {})) {
      if (!/^[A-Za-z0-9._@-]+\.json$/.test(n)) continue;
      // القديم ممكن يكون مخزّن JSON خام والتاني base64 — بنتعامل مع الاتنين
      const txt = String(val).trim();
      const body = txt.startsWith('{') || txt.startsWith('[') ? Buffer.from(txt, 'utf8') : Buffer.from(txt, 'base64');
      await fs.writeFile(path.join(this.dir, n), body);
    }
  }
}
