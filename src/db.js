const path = require('node:path');
const { createPrisma, toId } = require('./prisma');
const { getDbConfig } = require('./dbConfig');

let dbInstance = null;

function getDefaultSettings() {
  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailAppPass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const defaultMode = gmailUser && gmailAppPass ? 'app_password' : 'demo';

  return {
    provider_mode: defaultMode,
    gmail_user: gmailUser,
    gmail_app_password: gmailAppPass,
    sender_name: '',
    google_client_id: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    google_client_secret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
    google_redirect_uri: (process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/api/auth/google/callback').trim(),
    google_tokens: '',
    microsoft_client_id: (process.env.MICROSOFT_CLIENT_ID || '').trim(),
    microsoft_client_secret: (process.env.MICROSOFT_CLIENT_SECRET || '').trim(),
    microsoft_tenant_id: (process.env.MICROSOFT_TENANT_ID || 'common').trim(),
    microsoft_redirect_uri: (process.env.MICROSOFT_REDIRECT_URI || 'http://localhost:3000/api/auth/microsoft/callback').trim(),
    microsoft_tokens: '',
    auto_sync_minutes: '2',
    default_delay_ms: '2500',
    public_base_url: (process.env.PUBLIC_BASE_URL || '').trim(),
    last_reply_sync_at: ''
  };
}

function getAttachmentsDir() {
  if (process.env.ATTACHMENTS_DIR) {
    return process.env.ATTACHMENTS_DIR;
  }
  return path.join(__dirname, '..', 'data', 'attachments');
}

// Any fixed number: makes two copies of the app that start together take turns.
const STARTUP_LOCK = 727401;

async function initDb({ connection = getDbConfig(), schema } = {}) {
  if (!connection) {
    throw new Error('DB_PASSWORD is empty in .env. Fill in your PostgreSQL password there, then start again.');
  }
  await closeDb();
  const db = createPrisma({ connection, schema });
  try {
    await transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STARTUP_LOCK})`;
      await prepareData(tx);
    }, db);
  } catch (err) {
    await db.$disconnect();
    throw err;
  }
  dbInstance = db;
  return db;
}

// Everything inside fn is saved together, or not at all. Use the tx it receives, not getDb().
function transaction(fn, db = getDb()) {
  return db.$transaction(fn, { maxWait: 15000, timeout: 120000 });
}

// Fills in what a fresh database needs and applies changes made in .env.
async function prepareData(db) {
  await migrateExistingBounces(db);

  const defaults = getDefaultSettings();
  const saved = new Map((await db.setting.findMany()).map((s) => [s.key, s.value]));
  const missing = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (!saved.has(key) || (saved.get(key) === '' && value)) missing[key] = value;
  }
  await saveSettings(missing, db);

  // Sync explicit .env credentials so editing .env takes effect on restart
  const envOverrides = {
    gmail_user: defaults.gmail_user,
    gmail_app_password: defaults.gmail_app_password,
    google_client_id: defaults.google_client_id,
    google_client_secret: defaults.google_client_secret,
    microsoft_client_id: defaults.microsoft_client_id,
    microsoft_client_secret: defaults.microsoft_client_secret,
    microsoft_tenant_id: process.env.MICROSOFT_TENANT_ID ? defaults.microsoft_tenant_id : ''
  };
  const previousClientId = saved.get('google_client_id');
  if (defaults.google_client_id && previousClientId && previousClientId !== defaults.google_client_id) {
    await saveSettings({ google_tokens: '' }, db);
    for (const account of await db.senderAccount.findMany({ where: { provider_type: 'oauth2' } })) {
      const { google_tokens, ...config } = parseAccountRow(account).config;
      await db.senderAccount.update({ where: { id: account.id }, data: { config_json: JSON.stringify(config) } });
    }
  }

  await saveSettings(Object.fromEntries(Object.entries(envOverrides).filter(([, value]) => value)), db);

  // If App Password credentials are provided in .env and mode is still demo, switch to app_password
  if (defaults.gmail_user && defaults.gmail_app_password) {
    const { provider_mode } = await getAllSettings(db);
    if (provider_mode === 'demo') await saveSettings({ provider_mode: 'app_password' }, db);
  }

  await db.user.updateMany({ where: { role: { not: 'admin' } }, data: { role: 'user' } });
  await adoptOwnerless(db);
  await migrateDefaultSenderAccounts(db);

  // Sync .env Gmail App Password into sender_accounts so changing .env works in multi-account UI
  if (defaults.gmail_user && defaults.gmail_app_password) {
    const account = {
      label: `Gmail App Password (${defaults.gmail_user})`,
      email: defaults.gmail_user,
      config_json: JSON.stringify({ password: defaults.gmail_app_password })
    };
    const existing = await db.senderAccount.findFirst({
      where: { provider_type: 'app_password' },
      orderBy: { id: 'asc' }
    });
    if (existing) {
      await db.senderAccount.update({ where: { id: existing.id }, data: account });
    } else {
      await db.senderAccount.create({
        data: { ...account, provider_type: 'app_password', created_at: new Date().toISOString() }
      });
    }
  }
}

function getDb() {
  if (!dbInstance) throw new Error('The database is not connected.');
  return dbInstance;
}

async function closeDb() {
  const db = dbInstance;
  dbInstance = null;
  if (db) await db.$disconnect();
}

function decodeSnippetEntities(str = '') {
  return String(str)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

async function migrateExistingBounces(db) {
  const rows = await db.reply.findMany({
    select: { id: true, campaign_id: true, recipient_id: true, from_email: true, subject: true, snippet: true, is_bounce: true }
  });
  const touchedCampaigns = new Set();

  for (const r of rows) {
    const cleanSnippet = decodeSnippetEntities(r.snippet);
    if (cleanSnippet !== r.snippet) {
      await db.reply.update({ where: { id: r.id }, data: { snippet: cleanSnippet } });
    }

    const fromLower = String(r.from_email || '').toLowerCase();
    const subjLower = String(r.subject || '').toLowerCase();
    const looksBounce =
      fromLower.startsWith('mailer-daemon@') ||
      fromLower.startsWith('postmaster@') ||
      subjLower.includes('delivery status notification (failure)') ||
      subjLower.includes('undeliverable') ||
      subjLower.includes('mail delivery failed');

    if (looksBounce && !r.is_bounce) {
      await db.reply.update({ where: { id: r.id }, data: { is_bounce: 1 } });
      const { reply_count } = await db.recipient.findUnique({ where: { id: r.recipient_id } });
      await db.recipient.update({
        where: { id: r.recipient_id },
        data: {
          status: 'failed',
          replied_at: null,
          reply_count: Math.max(0, reply_count - 1),
          error_message: cleanSnippet,
          last_reply_snippet: ''
        }
      });
      touchedCampaigns.add(r.campaign_id);
    }
  }

  for (const campId of touchedCampaigns) {
    await recalculateCampaignCounters(campId, db);
  }
}

async function migrateDefaultSenderAccounts(db) {
  if (await db.senderAccount.findFirst()) return;

  const settings = await getAllSettings(db);
  const now = new Date().toISOString();
  const insert = (data) => db.senderAccount.create({ data: { ...data, created_at: now } });

  let liveAccountId = null;
  let liveMode = null;

  if (settings.google_tokens) {
    let tokEmail = settings.gmail_user || '';
    try {
      tokEmail = JSON.parse(settings.google_tokens).email || tokEmail;
    } catch {
      // ignore
    }
    const account = await insert({
      label: `Gmail API (${tokEmail || 'Google OAuth2'})`,
      provider_type: 'oauth2',
      email: tokEmail,
      sender_name: settings.sender_name || '',
      config_json: JSON.stringify({ google_tokens: settings.google_tokens }),
      is_default: 1
    });
    liveAccountId = account.id;
    liveMode = 'oauth2';
  } else if (settings.gmail_user && settings.gmail_app_password && settings.provider_mode === 'app_password') {
    const account = await insert({
      label: `Gmail App Password (${settings.gmail_user})`,
      provider_type: 'app_password',
      email: settings.gmail_user,
      sender_name: settings.sender_name || '',
      config_json: JSON.stringify({ password: settings.gmail_app_password }),
      is_default: 1
    });
    liveAccountId = account.id;
    liveMode = 'app_password';
  }

  const demo = await insert({
    label: 'Demo Sandbox',
    provider_type: 'demo',
    email: 'demo-sender@gmail.com',
    sender_name: settings.sender_name || 'Demo Sender',
    is_default: liveAccountId ? 0 : 1
  });

  // Link existing campaigns to migrated sender accounts
  const link = (mode, id) =>
    db.campaign.updateMany({ where: { sender_account_id: null, provider_mode: mode }, data: { sender_account_id: id } });
  if (liveAccountId && liveMode) await link(liveMode, liveAccountId);
  await link('demo', demo.id);
}

function parseAccountRow(row) {
  if (!row) return null;
  let config = {};
  try {
    config = JSON.parse(row.config_json || '{}');
  } catch {
    config = {};
  }
  return { ...row, config };
}

const DEFAULT_FIRST = [{ is_default: 'desc' }, { id: 'asc' }];

async function getSenderAccounts(db = getDb()) {
  return (await db.senderAccount.findMany({ orderBy: DEFAULT_FIRST })).map(parseAccountRow);
}

async function getSenderAccountById(id, db = getDb()) {
  return parseAccountRow(await db.senderAccount.findUnique({ where: { id: toId(id) } }));
}

// The email accounts the administrator lets this user send from.
async function getUserAccounts(userId, db = getDb()) {
  const rows = await db.senderAccount.findMany({ where: { users: { some: { user_id: userId } } }, orderBy: DEFAULT_FIRST });
  return rows.map(parseAccountRow);
}

// Why a campaign may not send right now, or null when it may. Asked before every email, so a change
// made by the administrator counts from the next email on.
async function whyBlocked(campaign, db = getDb()) {
  const user = await db.user.findUnique({
    where: { id: toId(campaign.user_id) },
    include: { sender_accounts: { where: { sender_account_id: toId(campaign.sender_account_id) } } }
  });
  if (!user || !user.is_active || user.role !== 'user') return 'This user can’t send emails.';
  if (!user.sender_accounts.length) {
    return 'You can’t send from this email account any more. Ask your administrator for access.';
  }
  if (!user.can_send_bulk && campaign.total_recipients > 1) {
    return 'You can only send to one person at a time. Ask your administrator to change this.';
  }
  return null;
}

function accountToProviderSettings(account, globalSettings) {
  if (!account) return globalSettings;
  const cfg = account.config || {};
  return {
    ...globalSettings,
    account_id: account.id,
    provider_mode: account.provider_type,
    gmail_user: account.email || globalSettings.gmail_user || '',
    sender_name: account.sender_name || globalSettings.sender_name || '',
    // The main Gmail password must never be sent to another company's mail server.
    gmail_app_password:
      cfg.password || (account.provider_type === 'smtp_pop3' ? '' : globalSettings.gmail_app_password) || '',
    google_tokens: cfg.google_tokens !== undefined ? cfg.google_tokens : globalSettings.google_tokens || '',
    microsoft_tokens: cfg.microsoft_tokens !== undefined ? cfg.microsoft_tokens : globalSettings.microsoft_tokens || '',
    smtp_host: cfg.smtp_host || '',
    smtp_port: cfg.smtp_port || 465,
    smtp_secure: cfg.smtp_secure !== undefined ? Boolean(cfg.smtp_secure) : true,
    smtp_user: cfg.smtp_user || account.email || '',
    smtp_password: cfg.smtp_password || cfg.password || '',
    inbound_protocol: cfg.inbound_protocol || 'pop3',
    inbound_host: cfg.inbound_host || '',
    inbound_port: cfg.inbound_port || 995,
    inbound_secure: cfg.inbound_secure !== undefined ? Boolean(cfg.inbound_secure) : true,
    inbound_user: cfg.inbound_user || cfg.smtp_user || account.email || '',
    inbound_password: cfg.inbound_password || cfg.smtp_password || cfg.password || ''
  };
}

// Anything saved before templates, contacts and campaigns had an owner goes to the first administrator.
async function adoptOwnerless(db) {
  const admin = await db.user.findFirst({ where: { role: 'admin' }, orderBy: { id: 'asc' } });
  if (!admin) return;
  for (const table of [db.template, db.contact, db.campaign]) {
    await table.updateMany({ where: { user_id: null }, data: { user_id: admin.id } });
  }
}

// Gives a new user three example emails to start from.
async function addStarterTemplates(userId, db = getDb()) {
  if (await db.template.findFirst({ where: { user_id: userId } })) return;

  const now = new Date().toISOString();
  const starters = [
    {
      name: 'Warm Outreach & Intro',
      category: 'Outreach',
      subject: 'Quick question for {{name}} at {{company}}',
      body_html: `<p>Hi {{name}},</p>
<p>I've been following what you and the team at <strong>{{company}}</strong> are building, and wanted to reach out quickly.</p>
<p>Are you open to a brief 10-minute chat this week about how we could collaborate?</p>
<p>Best regards,<br/>{{sender_name}}</p>`,
      body_text: `Hi {{name}},\n\nI've been following what you and the team at {{company}} are building, and wanted to reach out quickly.\n\nAre you open to a brief 10-minute chat this week about how we could collaborate?\n\nBest regards,\n{{sender_name}}`,
      variables: ['name', 'company', 'sender_name']
    },
    {
      name: 'Follow-Up Nudge',
      category: 'Follow-up',
      subject: 'Re: Checking back in, {{name}}',
      body_html: `<p>Hi {{name}},</p>
<p>Just floating this back to the top of your inbox in case my earlier note got buried.</p>
<p>Let me know if {{custom_topic}} is a priority for {{company}} right now—happy to send over a quick summary.</p>
<p>Thanks!<br/>{{sender_name}}</p>`,
      body_text: `Hi {{name}},\n\nJust floating this back to the top of your inbox in case my earlier note got buried.\n\nLet me know if {{custom_topic}} is a priority for {{company}} right now—happy to send over a quick summary.\n\nThanks!\n{{sender_name}}`,
      variables: ['name', 'custom_topic', 'company', 'sender_name']
    },
    {
      name: 'Event / Webinar Invite',
      category: 'Events',
      subject: 'You are invited: {{event_name}}',
      body_html: `<p>Hello {{name}},</p>
<p>We would love to have you join us for <strong>{{event_name}}</strong> on {{event_date}}.</p>
<p>Reply directly to this email with "Count me in" if you'd like us to reserve a spot for you from {{company}}.</p>
<p>Warmly,<br/>{{sender_name}}</p>`,
      body_text: `Hello {{name}},\n\nWe would love to have you join us for {{event_name}} on {{event_date}}.\n\nReply directly to this email with "Count me in" if you'd like us to reserve a spot for you from {{company}}.\n\nWarmly,\n{{sender_name}}`,
      variables: ['name', 'event_name', 'event_date', 'company', 'sender_name']
    }
  ];

  for (const tpl of starters) {
    await db.template.create({
      data: { ...tpl, user_id: userId, variables: JSON.stringify(tpl.variables), created_at: now, updated_at: now }
    });
  }
}

async function getAllSettings(db = getDb()) {
  const rows = await db.setting.findMany();
  const out = { ...getDefaultSettings() };
  for (const r of rows) {
    out[r.key] = r.value;
  }
  return out;
}

async function saveSettings(entries, db) {
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) continue;
    const text = String(value ?? '');
    await db.setting.upsert({ where: { key }, create: { key, value: text }, update: { value: text } });
  }
}

async function updateSettings(entries, db = getDb()) {
  await saveSettings(entries, db);
  return getAllSettings(db);
}

// Changes that touch a campaign's people and its totals take the campaign row first, so they queue up
// instead of blocking each other or saving out-of-date totals. Call inside a transaction.
// (Prisma has no way to ask for a row lock, so the locks and the totals below are written as SQL.)
async function lockCampaign(campaignId, tx) {
  const rows = await tx.$queryRaw`SELECT id FROM campaigns WHERE id = ${campaignId} FOR NO KEY UPDATE`;
  return rows.length > 0;
}

async function recalculateCampaignCounters(campaignId, tx) {
  if (!tx) return transaction((t) => recalculateCampaignCounters(campaignId, t));
  if (!(await lockCampaign(campaignId, tx))) return;
  await tx.$executeRaw`
    UPDATE campaigns
    SET (total_recipients, sent_count, failed_count, replied_count, opened_count) = (
      SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE status IN ('sent', 'replied')),
        COUNT(*) FILTER (WHERE status = 'failed'),
        COUNT(*) FILTER (WHERE status = 'replied' OR reply_count > 0),
        COUNT(*) FILTER (WHERE open_count > 0 OR status = 'replied' OR reply_count > 0)
      FROM campaign_recipients
      WHERE campaign_id = campaigns.id
    )
    WHERE id = ${campaignId}`;
}

// Makes changes to sender accounts take turns, so there is always one default and no lost update.
async function lockAccounts(tx) {
  await tx.$executeRaw`LOCK TABLE sender_accounts IN SHARE ROW EXCLUSIVE MODE`;
}

// Adds to an account's saved connection details without losing what another request just saved.
async function mergeAccountConfig(id, patch, { label, email } = {}) {
  await transaction(async (tx) => {
    await lockAccounts(tx);
    const acct = await getSenderAccountById(id, tx);
    if (!acct) return;
    await tx.senderAccount.update({
      where: { id: acct.id },
      data: {
        label: label || acct.label,
        email: email || acct.email,
        config_json: JSON.stringify({ ...acct.config, ...patch })
      }
    });
  });
}

module.exports = {
  initDb,
  getDb,
  closeDb,
  getAllSettings,
  updateSettings,
  transaction,
  recalculateCampaignCounters,
  lockCampaign,
  lockAccounts,
  mergeAccountConfig,
  getSenderAccounts,
  getSenderAccountById,
  getUserAccounts,
  whyBlocked,
  adoptOwnerless,
  addStarterTemplates,
  accountToProviderSettings,
  getAttachmentsDir
};
