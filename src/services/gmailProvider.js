const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { google } = require('googleapis');
const { getDb, getAllSettings, updateSettings, getSenderAccountById, mergeAccountConfig, getAttachmentsDir } = require('../db');
const { verifyPop3Connection, fetchNewPop3Messages } = require('./pop3Client');
const { htmlToPlainText } = require('./templateEngine');
const outlookProvider = require('./outlookProvider');

function buildRfcMessageId(domain = 'gmail-automation.local') {
  return `<${crypto.randomUUID()}@${domain}>`;
}

function formatFromHeader(senderName, email) {
  if (!senderName) return email;
  const cleanName = String(senderName).replace(/"/g, '');
  return `"${cleanName}" <${email}>`;
}

function createOAuth2Client(settings) {
  const clientId = settings.google_client_id;
  const clientSecret = settings.google_client_secret;
  const redirectUri = settings.google_redirect_uri || 'http://localhost:3000/api/auth/google/callback';
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth Client ID and Client Secret are required.');
  }
  const client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
  let storedTokens = {};
  if (settings.google_tokens) {
    try {
      storedTokens = JSON.parse(settings.google_tokens);
      client.setCredentials(storedTokens);
    } catch {
      // ignore invalid stored tokens
    }
  }
  client.on('tokens', (newTokens) => {
    storedTokens = { ...storedTokens, ...newTokens };
    const google_tokens = JSON.stringify(storedTokens);
    const save = async () => {
      if (settings.account_id) await mergeAccountConfig(settings.account_id, { google_tokens });
      else await updateSettings({ google_tokens });
    };
    save().catch((err) => console.error('Could not save the refreshed Google sign-in:', err.message));
  });
  return client;
}

function getGoogleAuthUrl(settings, stateParam = '') {
  const client = createOAuth2Client(settings);
  const opts = {
    access_type: 'offline',
    prompt: 'consent',
    scope: [
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/userinfo.email'
    ]
  };
  if (stateParam) opts.state = stateParam;
  return client.generateAuthUrl(opts);
}

function formatGmailApiError(err, accountEmail = '') {
  const msg = String(err?.message || '');
  const reason = err?.errors?.[0]?.reason || '';
  if (reason === 'failedPrecondition' || msg.includes('Precondition check failed')) {
    const acct = accountEmail ? ` (${accountEmail})` : '';
    return new Error(
      `Gmail service is not enabled on this Google Account${acct}. Sign in with a @gmail.com account or a Google Workspace account that has a Gmail mailbox.`
    );
  }
  return err;
}

async function exchangeGoogleCode(code, settings, accountId = null) {
  settings ??= await getAllSettings();
  const client = createOAuth2Client(settings);
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);

  let authedEmail = settings.gmail_user || '';
  try {
    const oauth2 = google.oauth2({ version: 'v2', auth: client });
    const userInfo = await oauth2.userinfo.get();
    if (userInfo.data?.email) authedEmail = userInfo.data.email;
  } catch {
    // ignore userinfo lookup failure
  }

  const gmail = google.gmail({ version: 'v1', auth: client });
  let profile;
  try {
    profile = await gmail.users.getProfile({ userId: 'me' });
  } catch (err) {
    if (!accountId) await updateSettings({ google_tokens: '' });
    throw formatGmailApiError(err, authedEmail);
  }
  const email = profile.data.emailAddress || authedEmail;

  const stored = { ...tokens, email };
  const serialized = JSON.stringify(stored);
  const db = getDb();

  if (accountId) {
    const acct = await getSenderAccountById(accountId, db);
    if (acct) {
      const nextLabel =
        !acct.label || acct.label === 'Gmail API' || acct.label.startsWith('Gmail API (')
          ? `Gmail API (${email})`
          : acct.label;
      await mergeAccountConfig(acct.id, { google_tokens: serialized }, { label: nextLabel, email });
      if (acct.is_default) {
        await updateSettings({ google_tokens: serialized, gmail_user: email }, db);
      }
    }
  } else {
    await updateSettings({
      google_tokens: serialized,
      gmail_user: email,
      provider_mode: 'oauth2'
    });
    // Also sync matching oauth2 sender account if present
    const existingOauth = await db.senderAccount.findFirst({
      where: { provider_type: 'oauth2' },
      orderBy: { id: 'asc' }
    });
    if (existingOauth) {
      await db.senderAccount.update({
        where: { id: existingOauth.id },
        data: { email, label: `Gmail API (${email})`, config_json: JSON.stringify({ google_tokens: serialized }) }
      });
    }
  }

  return { email, tokens: stored };
}

function wrapBase64(str) {
  const b64 = Buffer.from(str || '', 'utf8').toString('base64');
  return b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();
}

function wrapHtmlDocument(html = '') {
  const trimmed = String(html || '').trim();
  if (!trimmed) return '';
  if (/<html[\s>]/i.test(trimmed)) return trimmed;
  return `<!DOCTYPE html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111827;">${trimmed}</body></html>`;
}

function sanitizeHeaderVal(val = '') {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

const EXTENSION_MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.rtf': 'application/rtf',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.rar': 'application/vnd.rar',
  '.7z': 'application/x-7z-compressed',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo'
};

function inferMimeType(filename = '', providedMimeType = '') {
  const cleanProvided = String(providedMimeType || '').split(';')[0].trim().toLowerCase();
  if (cleanProvided && cleanProvided !== 'application/octet-stream') {
    return cleanProvided;
  }
  const ext = path.extname(String(filename || '')).toLowerCase();
  return EXTENSION_MIME_MAP[ext] || 'application/octet-stream';
}

function encodeMimeHeaderWord(value = '') {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(clean)) return clean.replace(/"/g, '_');
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function resolveAttachments(attachments = []) {
  const valid = [];
  for (const att of attachments || []) {
    if (!att) continue;
    // Only uploaded files can be attached. A path from the browser could point at any file on this computer.
    const storedName = path.basename(String(att.filename || ''));
    const resolvedPath = path.join(getAttachmentsDir(), storedName);
    if (!storedName || !fs.existsSync(resolvedPath)) continue;
    const displayName = String(att.originalName || att.filename || path.basename(resolvedPath)).replace(/["\r\n]/g, '_');
    valid.push({
      filename: displayName,
      path: resolvedPath,
      contentType: inferMimeType(displayName, att.mimeType)
    });
  }
  return valid;
}

function buildRawMimeMessage({ from, to, cc = '', bcc = '', replyTo = '', subject, html, text, rfcMessageId, attachments = [] }) {
  const altBoundary = `----=_Alt_${crypto.randomBytes(12).toString('hex')}`;
  const mixedBoundary = `----=_Mix_${crypto.randomBytes(12).toString('hex')}`;
  const cleanSubject = sanitizeHeaderVal(subject);
  const isAscii = /^[\x20-\x7E]*$/.test(cleanSubject);
  const encodedSubject = isAscii
    ? cleanSubject
    : `=?UTF-8?B?${Buffer.from(cleanSubject, 'utf8').toString('base64')}?=`;

  const resolvedAtts = resolveAttachments(attachments);
  const hasAttachments = resolvedAtts.length > 0;

  const headers = [
    `Date: ${new Date().toUTCString()}`,
    `From: ${from}`,
    `To: ${to}`,
    ...(cc ? [`Cc: ${sanitizeHeaderVal(cc)}`] : []),
    ...(bcc ? [`Bcc: ${sanitizeHeaderVal(bcc)}`] : []),
    ...(replyTo ? [`Reply-To: ${sanitizeHeaderVal(replyTo)}`] : []),
    `Subject: ${encodedSubject}`,
    ...(rfcMessageId ? [`Message-ID: ${rfcMessageId}`] : []),
    'MIME-Version: 1.0',
    hasAttachments
      ? `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`
      : `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    ''
  ];

  const altPart = [
    `--${altBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(text || ''),
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(wrapHtmlDocument(html || '')),
    '',
    `--${altBoundary}--`
  ];

  const lines = [...headers];
  if (hasAttachments) {
    lines.push(`--${mixedBoundary}`);
    lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    lines.push('');
    lines.push(...altPart);
    for (const att of resolvedAtts) {
      const fileBuf = fs.readFileSync(att.path);
      const mimeName = encodeMimeHeaderWord(att.filename);
      lines.push('');
      lines.push(`--${mixedBoundary}`);
      lines.push(`Content-Type: ${att.contentType}; name="${mimeName}"`);
      lines.push(`Content-Disposition: attachment; filename="${mimeName}"`);
      lines.push('Content-Transfer-Encoding: base64');
      lines.push('');
      lines.push(wrapBase64(fileBuf));
    }
    lines.push('');
    lines.push(`--${mixedBoundary}--`);
  } else {
    lines.push(...altPart);
  }

  return Buffer.from(lines.join('\r\n'), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function decodeBase64Url(data) {
  if (!data) return '';
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function extractGmailMessageBodies(payload) {
  let text = '';
  let html = '';

  function walk(part) {
    if (!part) return;
    if (part.mimeType === 'text/plain' && part.body?.data && !text) {
      text = decodeBase64Url(part.body.data);
    } else if (part.mimeType === 'text/html' && part.body?.data && !html) {
      html = decodeBase64Url(part.body.data);
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        walk(child);
      }
    }
  }

  walk(payload);
  return { text, html };
}

function decodeHtmlEntities(str = '') {
  return String(str)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function getHeaderValue(headers = [], name) {
  const target = name.toLowerCase();
  const found = headers.find((h) => String(h.name || '').toLowerCase() === target);
  return found ? found.value : '';
}

function parseAddressString(raw = '') {
  const match = String(raw).match(/^(?:"?([^"<]*)"?\s*)?<([^>]+)>$/);
  if (match) {
    return {
      name: (match[1] || '').trim(),
      email: (match[2] || '').trim().toLowerCase()
    };
  }
  return {
    name: '',
    email: String(raw).trim().toLowerCase()
  };
}

async function verifyConnection(settings) {
  settings ??= await getAllSettings();
  const mode = settings.provider_mode || 'demo';

  if (mode === 'demo') {
    return {
      ok: true,
      mode: 'demo',
      email: settings.gmail_user || 'demo-sender@gmail.com',
      message: 'Demo Sandbox active. Emails and replies can be tested safely without sending externally.'
    };
  }

  if (mode === 'app_password') {
    const user = (settings.gmail_user || '').trim();
    const pass = (settings.gmail_app_password || '').replace(/\s+/g, '');
    if (!user || !pass) {
      return {
        ok: false,
        mode,
        message: 'Gmail address and 16-character App Password are required.'
      };
    }

    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: { user, pass }
    });
    await transporter.verify();

    const imap = new ImapFlow({
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      auth: { user, pass },
      logger: false
    });
    await imap.connect();
    await imap.logout();

    return {
      ok: true,
      mode,
      email: user,
      message: `Connected to Gmail SMTP & IMAP as ${user}`
    };
  }

  if (mode === 'oauth2') {
    const client = createOAuth2Client(settings);
    if (!settings.google_tokens) {
      return {
        ok: false,
        mode,
        message: 'Google OAuth2 is not authorized yet. Click "Connect with Google" first.'
      };
    }
    const gmail = google.gmail({ version: 'v1', auth: client });
    let profile;
    try {
      profile = await gmail.users.getProfile({ userId: 'me' });
    } catch (err) {
      throw formatGmailApiError(err, settings.gmail_user);
    }
    return {
      ok: true,
      mode,
      email: profile.data.emailAddress,
      message: `Connected via Gmail API as ${profile.data.emailAddress}`
    };
  }

  if (mode === 'outlook_oauth2') {
    return outlookProvider.verifyMicrosoftConnection(settings);
  }

  if (mode === 'smtp_pop3') {
    const smtpHost = (settings.smtp_host || '').trim();
    const smtpPort = Number(settings.smtp_port || 465);
    const smtpSecure = settings.smtp_secure !== undefined ? Boolean(settings.smtp_secure) : smtpPort === 465;
    const smtpUser = (settings.smtp_user || settings.gmail_user || '').trim();
    const smtpPass = settings.smtp_password || settings.gmail_app_password || '';

    const inboundProto = (settings.inbound_protocol || 'pop3').toLowerCase();
    const inboundHost = (settings.inbound_host || '').trim();
    const inboundPort = Number(settings.inbound_port || (inboundProto === 'pop3' ? 995 : 993));
    const inboundSecure = settings.inbound_secure !== undefined ? Boolean(settings.inbound_secure) : true;
    const inboundUser = (settings.inbound_user || smtpUser).trim();
    const inboundPass = settings.inbound_password || smtpPass;

    if (smtpHost && smtpUser && !smtpPass) {
      return {
        ok: false,
        mode,
        message: `No password is saved for ${smtpUser}. Edit this account, type its password and save, then test again.`
      };
    }
    if (!smtpHost || !smtpUser) {
      return { ok: false, mode, message: 'SMTP host and username are required.' };
    }

    const heloName = smtpUser.includes('@') ? smtpUser.split('@')[1] : 'localhost.localdomain';
    const transporter = nodemailer.createTransport({
      name: heloName,
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      auth: { user: smtpUser, pass: smtpPass },
      tls: { rejectUnauthorized: false }
    });
    await transporter.verify();

    if (inboundHost && inboundUser && inboundPass) {
      if (inboundProto === 'pop3') {
        await verifyPop3Connection({
          host: inboundHost,
          port: inboundPort,
          secure: inboundSecure,
          user: inboundUser,
          password: inboundPass
        });
      } else {
        const imap = new ImapFlow({
          host: inboundHost,
          port: inboundPort,
          secure: inboundSecure,
          auth: { user: inboundUser, pass: inboundPass },
          tls: { rejectUnauthorized: false },
          logger: false
        });
        await imap.connect();
        await imap.logout();
      }
    }

    return {
      ok: true,
      mode,
      email: smtpUser,
      message: `Connected to ${smtpHost} (${inboundHost ? `${inboundProto.toUpperCase()} + SMTP` : 'SMTP'}) as ${smtpUser}`
    };
  }

  return { ok: false, mode, message: `Unknown provider mode: ${mode}` };
}

async function sendEmail(
  { to, cc = '', bcc = '', replyTo = '', subject, html, text, attachments = [] },
  settings
) {
  settings ??= await getAllSettings();
  const mode = settings.provider_mode || 'demo';
  const senderEmail = (settings.gmail_user || '').trim() || 'demo-sender@gmail.com';
  const senderDomain = senderEmail.includes('@') ? senderEmail.split('@')[1] : 'mailpulse.local';
  const rfcMessageId = buildRfcMessageId(senderDomain);
  const fromHeader = formatFromHeader(settings.sender_name, senderEmail);
  const resolvedAtts = resolveAttachments(attachments);

  if (mode === 'demo') {
    await new Promise((resolve) => setTimeout(resolve, 40));
    return {
      ok: true,
      mode: 'demo',
      messageId: `demo-${crypto.randomUUID()}`,
      rfcMessageId,
      threadId: `thread-${crypto.randomUUID()}`
    };
  }

  if (mode === 'app_password') {
    const user = (settings.gmail_user || '').trim();
    const pass = (settings.gmail_app_password || '').replace(/\s+/g, '');
    if (!user || !pass) {
      throw new Error('Gmail address and App Password are not configured.');
    }

    const transporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: { user, pass }
    });

    const info = await transporter.sendMail({
      from: formatFromHeader(settings.sender_name, user),
      to,
      ...(cc ? { cc } : {}),
      ...(bcc ? { bcc } : {}),
      ...(replyTo ? { replyTo } : {}),
      subject,
      html,
      text,
      ...(resolvedAtts.length ? { attachments: resolvedAtts } : {}),
      messageId: rfcMessageId
    });

    return {
      ok: true,
      mode: 'app_password',
      messageId: info.messageId || rfcMessageId,
      rfcMessageId: info.messageId || rfcMessageId,
      threadId: ''
    };
  }

  if (mode === 'oauth2') {
    if (!settings.google_tokens) {
      throw new Error('Google OAuth2 is not connected. Authorize in Settings first.');
    }
    const client = createOAuth2Client(settings);
    const gmail = google.gmail({ version: 'v1', auth: client });
    const raw = buildRawMimeMessage({
      from: fromHeader,
      to,
      cc,
      bcc,
      replyTo,
      subject,
      html,
      text,
      rfcMessageId: '',
      attachments
    });

    let res;
    try {
      res = await gmail.users.messages.send({
        userId: 'me',
        requestBody: { raw }
      });
    } catch (err) {
      throw formatGmailApiError(err, senderEmail);
    }

    return {
      ok: true,
      mode: 'oauth2',
      messageId: res.data.id || '',
      rfcMessageId,
      threadId: res.data.threadId || ''
    };
  }

  if (mode === 'outlook_oauth2') {
    return outlookProvider.sendEmailViaMicrosoftGraph(
      { to, cc, bcc, replyTo, subject, html, text, attachments },
      settings
    );
  }

  if (mode === 'smtp_pop3') {
    const smtpHost = (settings.smtp_host || '').trim();
    const smtpPort = Number(settings.smtp_port || 465);
    const smtpSecure = settings.smtp_secure !== undefined ? Boolean(settings.smtp_secure) : smtpPort === 465;
    const smtpUser = (settings.smtp_user || settings.gmail_user || '').trim();
    const smtpPass = settings.smtp_password || settings.gmail_app_password || '';
    if (!smtpHost || !smtpUser || !smtpPass) {
      throw new Error('Custom SMTP host, username, and password are not configured.');
    }

    const heloName = smtpUser.includes('@') ? smtpUser.split('@')[1] : senderDomain;
    const transporter = nodemailer.createTransport({
      name: heloName,
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      auth: { user: smtpUser, pass: smtpPass },
      tls: { rejectUnauthorized: false }
    });

    const info = await transporter.sendMail({
      from: formatFromHeader(settings.sender_name, senderEmail || smtpUser),
      to,
      ...(cc ? { cc } : {}),
      ...(bcc ? { bcc } : {}),
      ...(replyTo ? { replyTo } : {}),
      subject,
      html,
      text,
      ...(resolvedAtts.length ? { attachments: resolvedAtts } : {}),
      messageId: rfcMessageId
    });

    return {
      ok: true,
      mode: 'smtp_pop3',
      messageId: info.messageId || rfcMessageId,
      rfcMessageId: info.messageId || rfcMessageId,
      threadId: ''
    };
  }

  throw new Error(`Unsupported provider mode: ${mode}`);
}

function normalizeParsedInboundMessage(parsed, fallbackId) {
  const fromAddr = parsed.from?.value?.[0];
  const fromEmail = (fromAddr?.address || '').toLowerCase();
  const references = Array.isArray(parsed.references)
    ? parsed.references
    : parsed.references
    ? [parsed.references]
    : [];
  const rawText = (parsed.text || '').trim() || htmlToPlainText(parsed.html || '');

  return {
    messageId: parsed.messageId || fallbackId,
    inReplyTo: parsed.inReplyTo || '',
    references,
    threadId: '',
    fromEmail,
    fromName: fromAddr?.name || '',
    subject: parsed.subject || '',
    text: rawText,
    html: parsed.html || '',
    snippet: rawText.replace(/\s+/g, ' ').trim().slice(0, 220),
    receivedAt: (parsed.date || new Date()).toISOString()
  };
}

async function fetchRepliesViaImap(settings, sinceDate) {
  const isCustom = settings.provider_mode === 'smtp_pop3';
  const host = isCustom ? (settings.inbound_host || '').trim() : 'imap.gmail.com';
  const port = isCustom ? Number(settings.inbound_port || 993) : 993;
  const secure = isCustom && settings.inbound_secure !== undefined ? Boolean(settings.inbound_secure) : true;
  const user = (isCustom ? settings.inbound_user || settings.smtp_user || settings.gmail_user : settings.gmail_user || '').trim();
  const pass = isCustom
    ? settings.inbound_password || settings.smtp_password || settings.gmail_app_password || ''
    : (settings.gmail_app_password || '').replace(/\s+/g, '');

  if (!host || !user || !pass) {
    throw new Error('IMAP host, username, and password are required to sync IMAP replies.');
  }

  const imap = new ImapFlow({
    host,
    port,
    secure,
    auth: { user, pass },
    tls: { rejectUnauthorized: false },
    logger: false
  });

  const replies = [];
  await imap.connect();

  try {
    const lock = await imap.getMailboxLock('INBOX');
    try {
      const searchSince = sinceDate || new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
      let uids = [];
      try {
        uids = await imap.search({ since: searchSince }, { uid: true });
      } catch {
        uids = await imap.search({ all: true }, { uid: true });
      }
      const recentUids = uids.slice(-250);

      if (recentUids.length > 0) {
        for await (const msg of imap.fetch(recentUids, { source: true, uid: true }, { uid: true })) {
          const parsed = await simpleParser(msg.source);
          const normalized = normalizeParsedInboundMessage(parsed, `imap-${msg.uid}`);
          if (!normalized.fromEmail || normalized.fromEmail === user.toLowerCase()) continue;
          if (searchSince && new Date(normalized.receivedAt) < searchSince) continue;
          replies.push(normalized);
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await imap.logout().catch(() => {});
  }

  return replies;
}

async function fetchRepliesViaGmailApi(settings, threadIds = []) {
  if (!settings.google_tokens) {
    throw new Error('Google OAuth2 is not connected.');
  }
  const client = createOAuth2Client(settings);
  const gmail = google.gmail({ version: 'v1', auth: client });
  const myEmail = (settings.gmail_user || '').toLowerCase();
  const replies = [];

  const uniqueThreads = [...new Set(threadIds.filter((id) => id && !String(id).startsWith('thread-')))];
  for (const threadId of uniqueThreads) {
    let threadRes;
    try {
      threadRes = await gmail.users.threads.get({
        userId: 'me',
        id: threadId,
        format: 'full'
      });
    } catch (err) {
      // Skip deleted/invalid threads rather than aborting sync for all other campaigns
      const status = err?.status || err?.code;
      if (status === 404 || status === 400 || String(err?.message || '').includes('Invalid id')) {
        continue;
      }
      throw formatGmailApiError(err, myEmail);
    }

    const messages = threadRes.data.messages || [];
    for (const msg of messages) {
      const labelIds = msg.labelIds || [];
      const headers = msg.payload?.headers || [];
      const fromRaw = getHeaderValue(headers, 'From');
      const parsedFrom = parseAddressString(fromRaw);

      if (labelIds.includes('SENT') || labelIds.includes('DRAFT') || (myEmail && parsedFrom.email === myEmail)) {
        continue;
      }

      const { text, html } = extractGmailMessageBodies(msg.payload);
      const subject = getHeaderValue(headers, 'Subject');
      const rfcId = getHeaderValue(headers, 'Message-ID') || msg.id;
      const inReplyTo = getHeaderValue(headers, 'In-Reply-To');
      const refsRaw = getHeaderValue(headers, 'References');
      const references = refsRaw ? refsRaw.split(/\s+/).filter(Boolean) : [];
      const internalMs = Number(msg.internalDate || Date.now());

      replies.push({
        messageId: rfcId || msg.id,
        inReplyTo,
        references,
        threadId,
        fromEmail: parsedFrom.email,
        fromName: parsedFrom.name,
        subject,
        text: text.trim(),
        html,
        snippet: decodeHtmlEntities(msg.snippet || text.replace(/\s+/g, ' ').trim()).slice(0, 220),
        receivedAt: new Date(internalMs).toISOString()
      });
    }
  }

  return replies;
}

async function fetchRepliesViaPop3(settings) {
  const host = (settings.inbound_host || '').trim();
  const port = Number(settings.inbound_port || 995);
  const secure = settings.inbound_secure !== undefined ? Boolean(settings.inbound_secure) : true;
  const user = (settings.inbound_user || settings.smtp_user || settings.gmail_user || '').trim();
  const password = settings.inbound_password || settings.smtp_password || settings.gmail_app_password || '';
  if (!host || !user || !password) {
    throw new Error('POP3 host, username, and password are required to sync POP3 replies.');
  }

  const accountKey = settings.account_id ? `account_${settings.account_id}` : `pop3_${user}`;
  return fetchNewPop3Messages({
    accountKey,
    host,
    port,
    secure,
    user,
    password,
    db: getDb()
  });
}

module.exports = {
  buildRfcMessageId,
  buildRawMimeMessage,
  inferMimeType,
  getGoogleAuthUrl,
  exchangeGoogleCode,
  verifyConnection,
  sendEmail,
  fetchRepliesViaImap,
  fetchRepliesViaGmailApi,
  fetchRepliesViaPop3,
  normalizeParsedInboundMessage
};
