const net = require('node:net');
const tls = require('node:tls');
const { simpleParser } = require('mailparser');

class Pop3Connection {
  constructor({ host, port = 995, secure = true, timeoutMs = 20000 }) {
    this.host = host;
    this.port = Number(port);
    this.secure = Boolean(secure);
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.waiter = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      const opts = { host: this.host, port: this.port, rejectUnauthorized: false };
      this.socket = this.secure ? tls.connect(opts) : net.connect(opts);
      this.socket.setTimeout(this.timeoutMs, () => {
        this.socket.destroy(new Error(`POP3 connection timed out (${this.host}:${this.port})`));
      });

      this.socket.once('error', onError);
      this.socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this._flushWaiter();
      });

      this._expectResponse(false)
        .then((greeting) => {
          this.socket.removeListener('error', onError);
          if (!greeting.startsWith('+OK')) {
            return reject(new Error(`POP3 greeting error: ${greeting}`));
          }
          resolve(greeting);
        })
        .catch(reject);
    });
  }

  _expectResponse(multiline) {
    return new Promise((resolve, reject) => {
      this.waiter = { multiline, resolve, reject };
      this._flushWaiter();
    });
  }

  _flushWaiter() {
    if (!this.waiter) return;
    const { multiline, resolve, reject } = this.waiter;
    const text = this.buffer.toString('latin1');

    if (!multiline) {
      const idx = text.indexOf('\r\n');
      if (idx === -1) return;
      const line = text.slice(0, idx);
      this.buffer = this.buffer.subarray(idx + 2);
      this.waiter = null;
      if (line.startsWith('-ERR')) return reject(new Error(line));
      return resolve(line);
    }

    // Multiline: check first line for -ERR
    const firstLineEnd = text.indexOf('\r\n');
    if (firstLineEnd === -1) return;
    const firstLine = text.slice(0, firstLineEnd);
    if (firstLine.startsWith('-ERR')) {
      this.buffer = this.buffer.subarray(firstLineEnd + 2);
      this.waiter = null;
      return reject(new Error(firstLine));
    }

    const termIdx = text.indexOf('\r\n.\r\n', firstLineEnd);
    if (termIdx === -1) return;

    const rawBody = this.buffer.subarray(firstLineEnd + 2, termIdx);
    this.buffer = this.buffer.subarray(termIdx + 5);
    this.waiter = null;

    // Dot-unstuff lines beginning with ".."
    const unstuffed = rawBody
      .toString('utf8')
      .replace(/\r\n\.\./g, '\r\n.')
      .replace(/^\.\./, '.');
    resolve(unstuffed);
  }

  async command(cmd, multiline = false) {
    if (!this.socket || this.socket.destroyed) {
      throw new Error('POP3 socket is closed');
    }
    const promise = this._expectResponse(multiline);
    this.socket.write(`${cmd}\r\n`);
    return promise;
  }

  async login(user, password) {
    await this.command(`USER ${user}`);
    await this.command(`PASS ${password}`);
  }

  async quit() {
    if (!this.socket || this.socket.destroyed) return;
    await this.command('QUIT').catch(() => {});
    this.socket.end();
  }
}

async function verifyPop3Connection({ host, port = 995, secure = true, user, password }) {
  if (!host || !user || !password) {
    throw new Error('POP3 host, username, and password are required.');
  }
  const conn = new Pop3Connection({ host, port, secure });
  await conn.connect();
  try {
    await conn.login(user, password);
    const stat = await conn.command('STAT');
    return { ok: true, stat };
  } finally {
    await conn.quit();
  }
}

async function fetchNewPop3Messages({
  accountKey,
  host,
  port = 995,
  secure = true,
  user,
  password,
  db,
  maxFetch = 40
}) {
  if (!host || !user || !password) {
    throw new Error('POP3 host, username, and password are required.');
  }

  const conn = new Pop3Connection({ host, port, secure });
  await conn.connect();
  const messages = [];

  try {
    await conn.login(user, password);

    let uidEntries = [];
    try {
      const uidlRaw = await conn.command('UIDL', true);
      uidEntries = uidlRaw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const [num, ...rest] = line.split(/\s+/);
          return { num: Number(num), uid: rest.join(' ') || num };
        })
        .filter((e) => Number.isFinite(e.num) && e.uid);
    } catch {
      const listRaw = await conn.command('LIST', true);
      uidEntries = listRaw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const [num, size] = line.split(/\s+/);
          return { num: Number(num), uid: `msg-${num}-${size || 0}` };
        })
        .filter((e) => Number.isFinite(e.num));
    }

    const seenRows = await db.pop3SeenUid.findMany({ where: { account_key: accountKey }, select: { uid: true } });
    const seenSet = new Set(seenRows.map((r) => r.uid));
    const unseen = uidEntries.filter((e) => !seenSet.has(e.uid));

    // If first sync has a huge inbox, mark older messages seen and only fetch recent ones
    const now = new Date().toISOString();
    const markSeen = (uids) =>
      db.pop3SeenUid.createMany({
        data: uids.map((uid) => ({ account_key: accountKey, uid, seen_at: now })),
        skipDuplicates: true
      });

    if (unseen.length > maxFetch) {
      const older = unseen.slice(0, unseen.length - maxFetch);
      await markSeen(older.map((item) => item.uid));
    }

    const toFetch = unseen.slice(-maxFetch);
    for (const item of toFetch) {
      try {
        const rawSource = await conn.command(`RETR ${item.num}`, true);
        const parsed = await simpleParser(rawSource);
        const fromAddr = parsed.from?.value?.[0];
        const fromEmail = (fromAddr?.address || '').toLowerCase();
        await markSeen([item.uid]);

        if (!fromEmail || fromEmail === user.toLowerCase()) continue;

        const references = Array.isArray(parsed.references)
          ? parsed.references
          : parsed.references
          ? [parsed.references]
          : [];

        messages.push({
          messageId: parsed.messageId || `pop3-${accountKey}-${item.uid}`,
          inReplyTo: parsed.inReplyTo || '',
          references,
          threadId: '',
          fromEmail,
          fromName: fromAddr?.name || '',
          subject: parsed.subject || '',
          text: (parsed.text || '').trim(),
          html: parsed.html || '',
          snippet: (parsed.text || '').replace(/\s+/g, ' ').trim().slice(0, 220),
          receivedAt: (parsed.date || new Date()).toISOString()
        });
      } catch {
        // Skip malformed individual message without failing the batch
      }
    }
  } finally {
    await conn.quit();
  }

  return messages;
}

module.exports = {
  Pop3Connection,
  verifyPop3Connection,
  fetchNewPop3Messages
};
