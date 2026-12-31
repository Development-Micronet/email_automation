// Numbers for the administrator's dashboard and reports, and the daily chart on both home pages.
const { Prisma } = require('@prisma/client');
const { getDb } = require('../db');
const { toId } = require('../prisma');
const { findAttachment } = require('./attachments');
const { htmlToPlainText } = require('./templateEngine');

const { sql, join, empty } = Prisma;
const PAGE_SIZE = 50;
const LIST_SIZE = 20;
const PREVIEW_LENGTH = 240;
const REPLY_LENGTH = 900;
const PREVIEW_REPLIES = 3;
const DAYS = 14;

const isYes = (value) => value === '1' || value === 'true';

// Dates arrive as moments in time, so a "day" is the day where the administrator is.
function toMoment(value) {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw Object.assign(new Error('That is not a valid date.'), { status: 400 });
  }
  return date.toISOString();
}

// What came of an email. Used for the filter buttons above the list, with a count on each.
const RESULTS = {
  replied: sql`r.status <> 'failed' AND r.reply_count > 0`,
  waiting: sql`r.status <> 'failed' AND r.reply_count = 0`,
  failed: sql`r.status = 'failed'`
};

// An email written to one person in the Mail tab. Everything else was sent as a campaign.
const IS_SINGLE = sql`(c.total_recipients = 1 AND c.subject_override <> '')`;

function readFilters(query = {}) {
  return {
    from: toMoment(query.from),
    to: toMoment(query.to),
    userId: query.user_id ? toId(query.user_id) : null,
    search: String(query.search || '').trim(),
    result: Object.hasOwn(RESULTS, String(query.result)) ? String(query.result) : null,
    kind: ['single', 'campaign'].includes(query.kind) ? query.kind : null,
    campaignId: query.campaign_id ? toId(query.campaign_id) : null,
    practice: isYes(query.practice)
  };
}

const WHEN = sql`COALESCE(r.sent_at, c.created_at)`;

// Whether one of the columns contains the words. The words are never read as a pattern.
const contains = (search, columns) => sql`(${join(columns.map((column) => sql`position(lower(${search}) in lower(${column})) > 0`), ' OR ')})`;
const SEARCHED = [sql`r.email`, sql`r.name`, sql`r.rendered_subject`, sql`c.cc`, sql`c.bcc`];

// Emails that were sent or that failed. Ones still waiting are not part of a report yet.
function emailsWhere({ from, to, userId, search, result, kind, campaignId }, mode) {
  const parts = [sql`r.status IN ('sent', 'replied', 'failed')`];
  if (mode === 'real') parts.push(sql`c.provider_mode <> 'demo'`);
  if (mode === 'practice') parts.push(sql`c.provider_mode = 'demo'`);
  if (from) parts.push(sql`${WHEN} >= ${from}`);
  if (to) parts.push(sql`${WHEN} < ${to}`);
  if (userId !== null) parts.push(sql`c.user_id = ${userId}`);
  if (result) parts.push(sql`(${RESULTS[result]})`);
  if (kind) parts.push(kind === 'single' ? IS_SINGLE : sql`NOT ${IS_SINGLE}`);
  if (campaignId) parts.push(sql`c.id = ${campaignId}`);
  if (search) parts.push(contains(search, SEARCHED));
  return join(parts, ' AND ');
}

const modeOf = (filters) => (filters.practice ? 'all' : 'real');

// One line per user: how much they sent, how it went, and from which email accounts they may send.
function userReport(filters) {
  const only = filters.userId === null ? empty : sql`AND u.id = ${filters.userId}`;
  return getDb().$queryRaw`
    SELECT
      u.id, u.name, u.email, u.is_active,
      COALESCE(a.accounts, '') AS accounts,
      COALESCE(s.sent, 0) AS sent,
      COALESCE(s.failed, 0) AS failed,
      COALESCE(s.opened, 0) AS opened,
      COALESCE(s.replied, 0) AS replied,
      COALESCE(s.replies, 0) AS replies,
      COALESCE(s.people, 0) AS people,
      COALESCE(s.campaigns, 0) AS campaigns,
      COALESCE(s.singles, 0) AS singles,
      s.last_sent_at
    FROM users u
    LEFT JOIN (
      SELECT
        c.user_id,
        COUNT(*) FILTER (WHERE r.status IN ('sent', 'replied'))::int AS sent,
        COUNT(*) FILTER (WHERE r.status = 'failed')::int AS failed,
        COUNT(*) FILTER (WHERE r.status <> 'failed' AND (r.open_count > 0 OR r.reply_count > 0))::int AS opened,
        COUNT(*) FILTER (WHERE r.status <> 'failed' AND r.reply_count > 0)::int AS replied,
        COALESCE(SUM(r.reply_count), 0)::int AS replies,
        COUNT(DISTINCT r.email) FILTER (WHERE r.status IN ('sent', 'replied'))::int AS people,
        COUNT(DISTINCT c.id) FILTER (WHERE NOT ${IS_SINGLE})::int AS campaigns,
        COUNT(*) FILTER (WHERE ${IS_SINGLE})::int AS singles,
        MAX(r.sent_at) AS last_sent_at
      FROM campaign_recipients r
      JOIN campaigns c ON c.id = r.campaign_id
      WHERE ${emailsWhere(filters, modeOf(filters))}
      GROUP BY c.user_id
    ) s ON s.user_id = u.id
    LEFT JOIN (
      SELECT x.user_id, string_agg(COALESCE(NULLIF(sa.email, ''), sa.label), ', ' ORDER BY sa.id) AS accounts
      FROM user_sender_accounts x
      JOIN sender_accounts sa ON sa.id = x.sender_account_id
      GROUP BY x.user_id
    ) a ON a.user_id = u.id
    WHERE (u.role = 'user' OR s.user_id IS NOT NULL) ${only}
    ORDER BY sent DESC, u.name, u.id`;
}

// One line per email: who sent it, from where, to whom, and what came of it.
function emailReport(filters, { limit = null, offset = 0 } = {}) {
  return getDb().$queryRaw`
    SELECT
      r.id, u.id AS user_id, u.name AS user_name, u.email AS user_email,
      COALESCE(NULLIF(sa.email, ''), sa.label, '') AS from_email,
      r.email AS to_email, r.name AS to_name, c.cc, c.bcc,
      COALESCE(NULLIF(r.rendered_subject, ''), c.subject_override) AS subject,
      r.status, r.sent_at, ${WHEN} AS at, r.open_count, r.reply_count, r.replied_at, r.last_reply_snippet, r.error_message,
      (c.provider_mode = 'demo') AS practice
    FROM campaign_recipients r
    JOIN campaigns c ON c.id = r.campaign_id
    JOIN users u ON u.id = c.user_id
    LEFT JOIN sender_accounts sa ON sa.id = c.sender_account_id
    WHERE ${emailsWhere(filters, modeOf(filters))}
    ORDER BY ${filters.campaignId ? sql`(r.reply_count > 0) DESC,` : empty} ${WHEN} DESC, r.id DESC
    ${limit === null ? empty : sql`LIMIT ${limit} OFFSET ${offset}`}`;
}

// The first words of a message as plain text, without the older messages quoted below a reply.
function preview(html, text, length = PREVIEW_LENGTH) {
  const plain = text && text.trim()
    ? text
    : htmlToPlainText(String(html || '').replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<(style|script|title)\b[\s\S]*?(<\/\1>|$)/gi, ''));
  const own = plain.split(/^\s*(?:On\b.{0,200}(?:\n.{0,200})?\bwrote:|-{2,} ?Original Message ?-{2,}|>)/im)[0].trim() || plain;
  const line = own
    .replace(/&#(\d{1,6});/g, (_, code) => String.fromCodePoint(Math.min(Number(code), 0x10ffff)))
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > length ? `${line.slice(0, length).trimEnd()}…` : line;
}

// One page of emails as conversations: the start of what was written, the files, and the latest replies.
async function emailActivity(filters, page) {
  const emails = await emailReport(filters, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
  if (!emails.length) return [];
  const ids = join(emails.map((e) => e.id));
  const db = getDb();
  const [bodies, replies] = await Promise.all([
    db.$queryRaw`
      SELECT r.id, left(r.rendered_html, 20000) AS html, c.attachments_json
      FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
      WHERE r.id IN (${ids})`,
    db.$queryRaw`
      SELECT * FROM (
        SELECT
          p.recipient_id, p.from_email, p.from_name, p.received_at, p.is_bounce,
          left(p.body_text, 5000) AS text, left(p.body_html, 20000) AS html,
          ROW_NUMBER() OVER (PARTITION BY p.recipient_id ORDER BY p.received_at DESC, p.id DESC) AS newest
        FROM replies p
        WHERE p.recipient_id IN (${ids})
      ) latest
      WHERE newest <= ${PREVIEW_REPLIES}
      ORDER BY newest DESC`
  ]);
  const bodyOf = new Map(bodies.map((b) => [b.id, b]));
  return emails.map((e) => ({
    ...e,
    preview: preview(bodyOf.get(e.id)?.html),
    files: readAttachments(bodyOf.get(e.id) || {}).map((a) => a.originalName || a.filename || 'File'),
    replies: replies
      .filter((r) => r.recipient_id === e.id)
      .map((r) => ({ from_email: r.from_email, from_name: r.from_name, received_at: r.received_at, is_bounce: r.is_bounce, preview: preview(r.html, r.text) }))
  }));
}

// The campaigns, newest first, with what was sent and what came of each one.
// A search finds a campaign by its name or by anyone in it, and still shows the numbers for the whole campaign.
async function campaignReport(filters, page) {
  const db = getDb();
  const { search } = filters;
  const found = search ? sql`HAVING bool_or(${contains(search, [sql`c.name`, ...SEARCHED])})` : empty;
  const campaigns = await db.$queryRaw`
    SELECT
      c.id, c.name, c.status, c.cc, c.bcc, c.attachments_json,
      u.id AS user_id, u.name AS user_name, u.email AS user_email,
      COALESCE(NULLIF(sa.email, ''), sa.label, '') AS from_email,
      (c.provider_mode = 'demo') AS practice,
      MAX(${WHEN}) AS at,
      MIN(r.id) AS sample_id,
      COUNT(*) FILTER (WHERE r.status <> 'failed')::int AS sent,
      COUNT(*) FILTER (WHERE r.status = 'failed')::int AS failed,
      COUNT(*) FILTER (WHERE r.status <> 'failed' AND (r.open_count > 0 OR r.reply_count > 0))::int AS opened,
      COUNT(*) FILTER (WHERE ${RESULTS.replied})::int AS replied,
      COALESCE(SUM(r.reply_count), 0)::int AS replies,
      (COUNT(*) OVER ())::int AS total
    FROM campaign_recipients r
    JOIN campaigns c ON c.id = r.campaign_id
    JOIN users u ON u.id = c.user_id
    LEFT JOIN sender_accounts sa ON sa.id = c.sender_account_id
    WHERE ${emailsWhere({ ...filters, search: '', result: null, kind: 'campaign' }, modeOf(filters))}
    GROUP BY c.id, u.id, sa.id
    ${found}
    ORDER BY at DESC, c.id DESC
    LIMIT ${LIST_SIZE} OFFSET ${(page - 1) * LIST_SIZE}`;
  if (!campaigns.length) return { campaigns: [], total: 0 };

  const samples = await db.$queryRaw`
    SELECT r.id, r.email, r.name, r.rendered_subject AS subject, left(r.rendered_html, 20000) AS html
    FROM campaign_recipients r
    WHERE r.id IN (${join(campaigns.map((c) => c.sample_id))})`;
  const sampleOf = new Map(samples.map((s) => [s.id, s]));
  return {
    total: campaigns[0].total,
    campaigns: campaigns.map(({ sample_id, total, attachments_json, ...c }) => {
      const sample = sampleOf.get(sample_id) || {};
      return {
        ...c,
        files: readAttachments({ attachments_json }).map((a) => a.originalName || a.filename || 'File'),
        subject: sample.subject || '',
        preview: preview(sample.html),
        sample_to: sample.name || sample.email || ''
      };
    })
  };
}

// The replies themselves, newest first, each with the email it answers.
async function replyReport(filters, page) {
  const { search } = filters;
  const found = search ? sql`AND ${contains(search, [sql`p.from_email`, sql`p.from_name`, sql`p.subject`, sql`p.body_text`, sql`c.name`, ...SEARCHED])}` : empty;
  const replies = await getDb().$queryRaw`
    SELECT
      p.id, p.from_email, p.from_name, p.subject, p.received_at,
      left(p.body_text, 10000) AS text, left(p.body_html, 20000) AS html,
      r.id AS email_id, ${WHEN} AS sent_at,
      COALESCE(NULLIF(r.rendered_subject, ''), c.subject_override) AS sent_subject,
      CASE WHEN ${IS_SINGLE} THEN '' ELSE c.name END AS campaign_name,
      u.id AS user_id, u.name AS user_name, u.email AS user_email,
      (c.provider_mode = 'demo') AS practice,
      (COUNT(*) OVER ())::int AS total
    FROM replies p
    JOIN campaign_recipients r ON r.id = p.recipient_id
    JOIN campaigns c ON c.id = r.campaign_id
    JOIN users u ON u.id = c.user_id
    WHERE p.is_bounce = 0 AND ${emailsWhere({ ...filters, search: '', result: null }, modeOf(filters))} ${found}
    ORDER BY p.received_at DESC, p.id DESC
    LIMIT ${LIST_SIZE} OFFSET ${(page - 1) * LIST_SIZE}`;
  return {
    total: replies[0]?.total || 0,
    replies: replies.map(({ text, html, total, ...r }) => ({ ...r, message: preview(html, text, REPLY_LENGTH) }))
  };
}

// How many emails there are for each result, whichever one is being shown.
async function countResults(filters) {
  const [counts] = await getDb().$queryRaw`
    SELECT
      COUNT(*)::int AS all,
      COUNT(*) FILTER (WHERE ${RESULTS.replied})::int AS replied,
      COUNT(*) FILTER (WHERE ${RESULTS.waiting})::int AS waiting,
      COUNT(*) FILTER (WHERE ${RESULTS.failed})::int AS failed
    FROM campaign_recipients r
    JOIN campaigns c ON c.id = r.campaign_id
    JOIN users u ON u.id = c.user_id
    WHERE ${emailsWhere({ ...filters, result: null }, modeOf(filters))}`;
  return counts;
}

// The files that went with an email. An unreadable list counts as no files.
function readAttachments(campaign) {
  try {
    const list = JSON.parse(campaign.attachments_json);
    return Array.isArray(list) ? list.filter(Boolean) : [];
  } catch {
    return [];
  }
}

const REPORTED = { status: { in: ['sent', 'replied', 'failed'] }, campaign: { user_id: { not: null } } };

async function emailAttachment(emailId, index) {
  const found = await getDb().recipient.findFirst({ where: { id: toId(emailId), ...REPORTED }, include: { campaign: true } });
  const file = found && readAttachments(found.campaign)[Number(index)];
  const fullPath = file && findAttachment(file.filename);
  return fullPath ? { fullPath, name: String(file.originalName || file.filename) } : null;
}

// Everything about one user: their settings, their numbers and the people they wrote to.
async function userDetails(id, filters) {
  const db = getDb();
  const user = await db.user.findUnique({
    where: { id: toId(id) },
    include: {
      sender_accounts: { include: { sender_account: true }, orderBy: { sender_account_id: 'asc' } },
      _count: { select: { templates: true, contacts: true } }
    }
  });
  if (!user) return null;

  const theirs = { ...filters, userId: user.id, search: '', result: null, kind: null, campaignId: null };
  const where = emailsWhere(theirs, modeOf(theirs));
  const [[numbers], people] = await Promise.all([
    userReport(theirs),
    db.$queryRaw`
      SELECT
        r.email,
        MAX(r.name) AS name,
        COUNT(*) FILTER (WHERE r.status <> 'failed')::int AS sent,
        COUNT(*) FILTER (WHERE r.status = 'failed')::int AS failed,
        COALESCE(SUM(r.open_count), 0)::int AS opens,
        COALESCE(SUM(r.reply_count), 0)::int AS replies,
        MAX(${WHEN}) AS last_at,
        (COUNT(*) OVER ())::int AS total
      FROM campaign_recipients r
      JOIN campaigns c ON c.id = r.campaign_id
      WHERE ${where}
      GROUP BY r.email
      ORDER BY replies DESC, last_at DESC, r.email
      LIMIT ${LIST_SIZE}`
  ]);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    is_active: Boolean(user.is_active),
    can_send_bulk: Boolean(user.can_send_bulk),
    created_at: user.created_at,
    last_login_at: user.last_login_at,
    accounts: user.sender_accounts.map(({ sender_account: a }) => a.email || a.label),
    templates: user._count.templates,
    contacts: user._count.contacts,
    numbers: numbers || { sent: 0, failed: 0, opened: 0, replied: 0, replies: 0, people: 0, last_sent_at: null },
    people: people.map(({ total, ...p }) => p),
    totalPeople: people[0]?.total || 0
  };
}

// Everything about one email: what was written, from where, when it was opened, and all replies.
async function emailDetails(id) {
  const found = await getDb().recipient.findFirst({
    where: { id: toId(id), ...REPORTED },
    include: {
      campaign: { include: { user: true, sender_account: true } },
      replies: { orderBy: [{ received_at: 'asc' }, { id: 'asc' }] },
      opens: { orderBy: { id: 'desc' }, take: 20, select: { opened_at: true } }
    }
  });
  if (!found) return null;
  const { campaign, replies, opens, ...r } = found;
  return {
    id: r.id,
    user_id: campaign.user.id,
    user_name: campaign.user.name,
    user_email: campaign.user.email,
    from_email: campaign.sender_account?.email || campaign.sender_account?.label || '',
    to_email: r.email,
    to_name: r.name,
    cc: campaign.cc,
    bcc: campaign.bcc,
    reply_to: campaign.reply_to,
    campaign_name: campaign.name,
    campaign_size: campaign.total_recipients,
    subject: r.rendered_subject || campaign.subject_override,
    body_html: r.rendered_html,
    attachments: readAttachments(campaign).map((a) => ({
      name: a.originalName || a.filename || 'File',
      size: Number(a.size) || 0,
      available: Boolean(findAttachment(a.filename))
    })),
    status: r.status,
    error_message: r.error_message,
    practice: campaign.provider_mode === 'demo',
    at: r.sent_at || campaign.created_at,
    open_count: r.open_count,
    opened_at: opens.map((o) => o.opened_at),
    reply_count: r.reply_count,
    replies: replies.map(({ from_email, from_name, subject, body_text, body_html, received_at, is_bounce }) => ({
      from_email, from_name, subject, body_text, body_html, received_at, is_bounce
    }))
  };
}

async function countEmails(filters, mode = modeOf(filters)) {
  const [{ count }] = await getDb().$queryRaw`
    SELECT COUNT(*)::int AS count
    FROM campaign_recipients r
    JOIN campaigns c ON c.id = r.campaign_id
    JOIN users u ON u.id = c.user_id
    WHERE ${emailsWhere(filters, mode)}`;
  return count;
}

const countHiddenPractice = (filters) => (filters.practice ? 0 : countEmails(filters, 'practice'));

// Emails sent and replies received on each of the last 14 days. "scope" limits it to some campaigns (c).
async function dailyActivity(scope) {
  const db = getDb();
  const day = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
  const since = day(DAYS - 1);
  const [sent, replies] = await Promise.all([
    db.$queryRaw`
      SELECT substr(r.sent_at, 1, 10) AS day, COUNT(*)::int AS count
      FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
      WHERE r.sent_at >= ${since} AND ${scope}
      GROUP BY day`,
    db.$queryRaw`
      SELECT substr(p.received_at, 1, 10) AS day, COUNT(*)::int AS count
      FROM replies p JOIN campaigns c ON c.id = p.campaign_id
      WHERE p.is_bounce = 0 AND p.received_at >= ${since} AND ${scope}
      GROUP BY day`
  ]);
  const countOn = (rows, date) => rows.find((r) => r.day === date)?.count || 0;
  return Array.from({ length: DAYS }, (_, i) => {
    const date = day(DAYS - 1 - i);
    return { date, sent: countOn(sent, date), replies: countOn(replies, date) };
  });
}

const activityOfUser = (userId) => dailyActivity(sql`c.user_id = ${userId} AND c.deleted_at IS NULL`);
const activityOfEveryone = () => dailyActivity(sql`c.provider_mode <> 'demo'`);

// A cell that starts like a formula would run when the file is opened in Excel, so it is marked as text.
function csvCell(value) {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

// The first character tells Excel the file is UTF-8, so names in any language show correctly.
function toCsv(headers, rows) {
  return `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
}

module.exports = {
  PAGE_SIZE,
  LIST_SIZE,
  readFilters,
  userReport,
  emailReport,
  emailActivity,
  countResults,
  campaignReport,
  replyReport,
  emailDetails,
  emailAttachment,
  userDetails,
  countHiddenPractice,
  activityOfUser,
  activityOfEveryone,
  toCsv
};
