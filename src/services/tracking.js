const crypto = require('node:crypto');
const { getDb, transaction, recalculateCampaignCounters, lockCampaign } = require('../db');

// 1x1 transparent GIF
const PIXEL_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function newToken() {
  return crypto.randomBytes(16).toString('hex');
}

function isPublicUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol)) return false;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return false;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
  return true;
}

function getPublicBaseUrl(settings) {
  const raw = String(settings.public_base_url || '').trim().replace(/\/+$/, '');
  return raw && isPublicUrl(raw) ? raw : '';
}

function trackingStatus(settings) {
  const raw = String(settings.public_base_url || '').trim();
  const base = getPublicBaseUrl(settings);
  return { enabled: Boolean(base), configured: Boolean(raw), baseUrl: base || raw };
}

function pixelTag(token, baseUrl) {
  return `<img src="${baseUrl}/t/o/${token}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0" />`;
}

// Adds the invisible tracking image to the html that is actually sent (never to the stored copy).
function injectPixel(html, token, baseUrl) {
  if (!token || !baseUrl) return html;
  const tag = pixelTag(token, baseUrl);
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${tag}</body>`);
  return `${html}${tag}`;
}

async function ensureToken(db, recipient) {
  if (recipient.tracking_token) return recipient.tracking_token;
  const token = newToken();
  await db.recipient.updateMany({ where: { id: recipient.id }, data: { tracking_token: token } });
  return token;
}

// Opens fired within a few seconds of sending are almost always mail-server scanners, not people.
const SCANNER_WINDOW_MS = 8000;

async function recordOpen(token, userAgent = '') {
  if (!/^[a-f0-9]{32}$/.test(token)) return false;
  const rec = await getDb().recipient.findFirst({ where: { tracking_token: token } });
  if (!rec) return false;
  const now = new Date();
  if (rec.sent_at && now.getTime() - new Date(rec.sent_at).getTime() < SCANNER_WINDOW_MS) return false;
  const iso = now.toISOString();
  return transaction(async (tx) => {
    if (!(await lockCampaign(rec.campaign_id, tx))) return false;
    await tx.emailOpen.create({
      data: { recipient_id: rec.id, opened_at: iso, user_agent: String(userAgent).slice(0, 300) }
    });
    await tx.recipient.update({
      where: { id: rec.id },
      data: { open_count: { increment: 1 }, last_opened_at: iso }
    });
    await tx.recipient.updateMany({ where: { id: rec.id, first_opened_at: null }, data: { first_opened_at: iso } });
    await recalculateCampaignCounters(rec.campaign_id, tx);
    return true;
  });
}

module.exports = {
  PIXEL_GIF,
  newToken,
  getPublicBaseUrl,
  trackingStatus,
  injectPixel,
  ensureToken,
  recordOpen,
  isPublicUrl
};
