const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parse } = require('csv-parse/sync');
const {
  getDb,
  transaction,
  lockAccounts,
  getAllSettings,
  updateSettings,
  getSenderAccounts,
  getSenderAccountById,
  getUserAccounts,
  accountToProviderSettings,
  getAttachmentsDir
} = require('../db');
const { extractVariables, renderTemplate, htmlToPlainText } = require('../services/templateEngine');
const gmailProvider = require('../services/gmailProvider');
const outlookProvider = require('../services/outlookProvider');
const campaignRunner = require('../services/campaignRunner');
const replyTracker = require('../services/replyTracker');
const tracking = require('../services/tracking');
const { findAttachment, sendAttachment } = require('../services/attachments');
const { activityOfUser } = require('../services/reports');
const { columnChoices, sendExport } = require('../services/csvExport');
const { requireAdmin, requireUser } = require('../auth');
const { asyncRouter, catchAsync } = require('../asyncRouter');
const { describeDbError, toId } = require('../prisma');

const MAX_DELAY_MS = 24 * 60 * 60 * 1000;

const NEWEST_CREATED = [{ created_at: 'desc' }, { id: 'desc' }];
const NEWEST_RECEIVED = [{ received_at: 'desc' }, { id: 'desc' }];
const CAMPAIGN_NAMES = {
  template: { select: { name: true } },
  sender_account: { select: { label: true, email: true } }
};
const REPLY_NAMES = {
  campaign: { select: { name: true } },
  recipient: { select: { name: true, status: true } }
};

// The pages expect the template and sender names next to the campaign's own fields.
function flattenCampaign({ template, sender_account, ...campaign }) {
  return {
    ...campaign,
    template_name: template?.name ?? null,
    sender_label: sender_account?.label ?? null,
    sender_email: sender_account?.email ?? null
  };
}

// Column titles people use in their files, without spaces and signs ("E-mail ID" is read as "emailid").
const CSV_COLUMNS = {
  email: ['email', 'gmail', 'emailaddress', 'emailid', 'mail', 'mailid'],
  name: ['name', 'fullname', 'contactname', 'contactperson'],
  firstName: ['firstname'],
  lastName: ['lastname', 'surname'],
  company: ['company', 'companyname', 'organization', 'organisation'],
  role: ['role', 'title', 'jobtitle', 'designation', 'position']
};
const isEmail = (text) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(text);

// Reads people from a CSV file: commas, semicolons or tabs, with or without a row of titles.
function readPeople(csv) {
  const rows = parse(csv, { bom: true, delimiter: [',', ';', '\t'], skip_empty_lines: true, skip_records_with_empty_values: true, relax_column_count: true, trim: true });
  const simple = (title) => title.toLowerCase().replace(/[^a-z0-9]/g, '');
  let titles = ['email', 'name', 'company', 'role'];
  if (rows.length && !rows[0].some(isEmail)) {
    titles = rows.shift().map((title) => title.toLowerCase());
    if (!titles.some((title) => CSV_COLUMNS.email.includes(simple(title)))) {
      throw Object.assign(new Error('No email column found. Name one column “email” in the first row of the file.'), { status: 400 });
    }
  }
  const people = new Map();
  let skipped = 0;
  for (const row of rows) {
    const values = Object.fromEntries(titles.map((title, i) => [title, row[i] || '']).filter(([title]) => title));
    const find = (column) => CSV_COLUMNS[column].map((wanted) => titles.findIndex((title) => simple(title) === wanted)).map((i) => row[i]).find(Boolean) || '';
    const email = find('email').toLowerCase();
    if (!isEmail(email)) {
      skipped++;
      continue;
    }
    const name = find('name') || [find('firstName'), find('lastName')].filter(Boolean).join(' ');
    const person = { email, name, company: find('company'), role: find('role') };
    if (!people.has(email)) people.set(email, { ...person, variables: { ...values, ...person } });
  }
  return { people: [...people.values()], skipped, repeated: rows.length - skipped - people.size };
}

// Adds new people and updates known ones. An empty value never wipes out one that is already saved.
async function saveContacts(userId, contacts) {
  const now = new Date().toISOString();
  await transaction(async (tx) => {
    for (const contact of contacts) {
      const { email, custom_fields, ...details } = contact;
      const filledIn = Object.fromEntries(Object.entries(details).filter(([, value]) => value));
      await tx.contact.upsert({
        where: { user_id_email: { user_id: userId, email } },
        create: { ...contact, user_id: userId, created_at: now },
        update: { ...filledIn, custom_fields }
      });
    }
  });
}

// Everyone works with their own templates, contacts and campaigns only.
const mine = (req) => ({ user_id: req.user.id });
const myCampaigns = (req) => ({ user_id: req.user.id, deleted_at: null });

function createApiRouter({ onSettingsUpdated } = {}) {
  const router = asyncRouter();

  // ---------------- Who may use what ----------------
  router.use(
    ['/dashboard', '/opens', '/uploads', '/templates', '/contacts', '/campaigns', '/replies', '/recipients'],
    requireUser
  );
  router.use(['/settings', '/auth'], requireAdmin);
  router.use('/accounts', (req, res, next) => {
    if (req.method === 'GET' && req.path === '/') return next(); // users see the accounts they may send from
    return requireAdmin(req, res, next);
  });

  router.use(
    '/campaigns/:id',
    catchAsync(async (req, res, next) => {
      const found = await getDb().campaign.count({ where: { ...myCampaigns(req), id: toId(req.params.id) } });
      if (!found) return res.status(404).json({ error: 'Campaign not found.' });
      next();
    })
  );
  router.use(
    '/recipients/:id',
    catchAsync(async (req, res, next) => {
      const found = await getDb().recipient.count({ where: { id: toId(req.params.id), campaign: myCampaigns(req) } });
      if (!found) return res.status(404).json({ error: 'Recipient not found.' });
      next();
    })
  );

  // ---------------- Your profile ----------------
  router.get('/profile', async (req, res) => {
    const accounts = req.user.role === 'user' ? await getUserAccounts(req.user.id) : [];
    const { id, name, email, role, can_send_bulk } = req.user;
    res.json({ user: { id, name, email, role, can_send_bulk }, accounts: accounts.map(describeAccount) });
  });

  router.put('/profile', async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Please enter your name.' });
    await getDb().user.update({ where: { id: req.user.id }, data: { name } });
    res.json({ ok: true });
  });

  // ---------------- Dashboard & Analytics ----------------
  router.get('/dashboard', async (req, res) => {
    const db = getDb();

    const campaign = myCampaigns(req);
    const count = (where) => db.recipient.count({ where: { ...where, campaign } });
    const replied = { OR: [{ status: 'replied' }, { reply_count: { gt: 0 } }] };
    const [
      totalCampaigns,
      totalTemplates,
      totalContacts,
      totalRecipients,
      totalSent,
      totalReplied,
      totalOpened,
      totalFailed,
      totalQueued,
      unreadReplies
    ] = await Promise.all([
      db.campaign.count({ where: campaign }),
      db.template.count({ where: mine(req) }),
      db.contact.count({ where: mine(req) }),
      count(),
      count({ status: { in: ['sent', 'replied'] } }),
      count(replied),
      count({ OR: [{ open_count: { gt: 0 } }, ...replied.OR] }),
      count({ status: 'failed' }),
      count({ status: { in: ['queued', 'sending'] } }),
      db.reply.count({ where: { is_read: 0, campaign } })
    ]);

    const openRate = totalSent > 0 ? Number(((totalOpened / totalSent) * 100).toFixed(1)) : 0;
    const replyRate = totalSent > 0 ? Number(((totalReplied / totalSent) * 100).toFixed(1)) : 0;

    const campaigns = (
      await db.campaign.findMany({ where: campaign, include: CAMPAIGN_NAMES, orderBy: NEWEST_CREATED, take: 10 })
    ).map(flattenCampaign);

    const recentReplies = (
      await db.reply.findMany({ where: { campaign }, include: REPLY_NAMES, orderBy: NEWEST_RECEIVED, take: 15 })
    ).map(({ campaign, recipient, ...r }) => ({
      ...r,
      campaign_name: campaign.name,
      recipient_name: recipient.name
    }));

    const settings = await getAllSettings(db);
    const accounts = await getUserAccounts(req.user.id, db);
    const mainAccount = accounts[0];

    res.json({
      kpis: {
        totalCampaigns,
        totalTemplates,
        totalContacts,
        totalRecipients,
        totalSent,
        totalReplied,
        totalOpened,
        openRate,
        totalFailed,
        totalQueued,
        unreadReplies,
        replyRate
      },
      campaigns,
      recentReplies,
      timeline: await activityOfUser(req.user.id),
      providerMode: mainAccount ? mainAccount.provider_type : 'none',
      gmailUser: mainAccount ? mainAccount.email : '',
      lastReplySyncAt: settings.last_reply_sync_at,
      openTracking: tracking.trackingStatus(settings),
      accountCount: accounts.length
    });
  });

  // Most recent opens across all campaigns (for the dashboard feed)
  router.get('/opens/recent', async (req, res) => {
    const opened = await getDb().recipient.findMany({
      where: { open_count: { gt: 0 }, campaign: myCampaigns(req) },
      include: { campaign: { select: { name: true } } },
      orderBy: [{ last_opened_at: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      take: 10
    });
    const rows = opened.map((r) => ({
      recipient_id: r.id,
      email: r.email,
      name: r.name,
      open_count: r.open_count,
      last_opened_at: r.last_opened_at,
      first_opened_at: r.first_opened_at,
      status: r.status,
      campaign_name: r.campaign.name
    }));
    res.json(rows);
  });

  // ---------------- Attachments Upload ----------------
  router.post('/uploads', async (req, res) => {
    let rawFilename = '';
    let providedMime = '';
    let buffer;

    if (Buffer.isBuffer(req.body)) {
      const hdrName = String(req.get('x-filename') || '');
      try {
        rawFilename = decodeURIComponent(hdrName).trim();
      } catch {
        rawFilename = hdrName.trim();
      }
      providedMime = String(req.get('x-mime-type') || '').trim();
      buffer = req.body;
    } else {
      const { filename, mimeType, contentBase64 } = req.body || {};
      rawFilename = String(filename || '').trim();
      providedMime = String(mimeType || '').trim();
      if (!rawFilename || !contentBase64) {
        return res.status(400).json({ error: 'Filename and file content are required.' });
      }
      const base64Clean = String(contentBase64).includes(',')
        ? String(contentBase64).split(',').pop()
        : String(contentBase64);
      buffer = Buffer.from(base64Clean, 'base64');
    }

    if (!rawFilename) {
      return res.status(400).json({ error: 'Filename is required.' });
    }
    if (!buffer || buffer.length === 0) {
      return res.status(400).json({ error: 'Empty file cannot be attached.' });
    }
    if (buffer.length > 25 * 1024 * 1024) {
      return res.status(400).json({ error: 'Attachment exceeds 25 MB limit.' });
    }

    const dir = getAttachmentsDir();
    fs.mkdirSync(dir, { recursive: true });
    const originalName = path.basename(rawFilename);
    const safeOrig = originalName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'attachment';
    const id = crypto.randomUUID();
    const storedName = `${id}-${safeOrig}`;
    const storedPath = path.join(dir, storedName);
    fs.writeFileSync(storedPath, buffer);

    const mimeType = gmailProvider.inferMimeType(originalName, providedMime);
    res.status(201).json({
      id,
      originalName,
      filename: storedName,
      mimeType,
      size: buffer.length,
      path: storedPath,
      previewUrl: `/api/uploads/${encodeURIComponent(storedName)}`
    });
  });

  router.get('/uploads/:filename', async (req, res) => {
    const fullPath = findAttachment(req.params.filename);
    if (!fullPath) return res.status(404).json({ error: 'Attachment not found.' });
    sendAttachment(res, fullPath);
  });

  // ---------------- Templates ----------------
  router.get('/templates', async (req, res) => {
    const db = getDb();
    const rows = await db.template.findMany({ where: mine(req), orderBy: [{ updated_at: 'desc' }, { id: 'asc' }] });
    res.json(
      rows.map((r) => ({
        ...r,
        variables: safeJsonParse(r.variables, []),
        attachments: safeJsonParse(r.attachments_json, [])
      }))
    );
  });

  router.post('/templates', async (req, res) => {
    const db = getDb();
    const { name, subject, body_html, body_text, category, attachments = [] } = req.body || {};
    if (!name || !subject) {
      return res.status(400).json({ error: 'Template name and subject are required.' });
    }

    const html = body_html || '';
    const text = body_text || htmlToPlainText(html);
    const variables = extractVariables(subject, html, text);
    const cleanAttachments = Array.isArray(attachments) ? attachments : [];
    const now = new Date().toISOString();

    const created = await db.template.create({
      data: {
        ...mine(req),
        name: name.trim(),
        subject: subject.trim(),
        body_html: html,
        body_text: text,
        variables: JSON.stringify(variables),
        attachments_json: JSON.stringify(cleanAttachments),
        category: (category || 'General').trim(),
        created_at: now,
        updated_at: now
      }
    });
    res.status(201).json({ ...created, variables, attachments: cleanAttachments });
  });

  router.put('/templates/:id', async (req, res) => {
    const db = getDb();
    const id = toId(req.params.id);
    const existing = await db.template.findFirst({ where: { ...mine(req), id } });
    if (!existing) return res.status(404).json({ error: 'Template not found.' });

    const { name, subject, body_html, body_text, category, attachments } = req.body || {};
    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const nextSubject = subject !== undefined ? String(subject).trim() : existing.subject;
    const nextHtml = body_html !== undefined ? String(body_html) : existing.body_html;
    const nextText = body_text !== undefined ? String(body_text) : htmlToPlainText(nextHtml);
    const nextCategory = category !== undefined ? String(category).trim() : existing.category;
    const nextAttachments = Array.isArray(attachments)
      ? attachments
      : safeJsonParse(existing.attachments_json, []);
    const variables = extractVariables(nextSubject, nextHtml, nextText);
    const now = new Date().toISOString();

    const updated = await db.template.update({
      where: { id },
      data: {
        name: nextName,
        subject: nextSubject,
        body_html: nextHtml,
        body_text: nextText,
        variables: JSON.stringify(variables),
        attachments_json: JSON.stringify(nextAttachments),
        category: nextCategory,
        updated_at: now
      }
    });
    res.json({ ...updated, variables, attachments: nextAttachments });
  });

  router.post('/templates/:id/duplicate', async (req, res) => {
    const db = getDb();
    const id = toId(req.params.id);
    const existing = await db.template.findFirst({ where: { ...mine(req), id } });
    if (!existing) return res.status(404).json({ error: 'Template not found.' });

    const now = new Date().toISOString();
    const { id: _id, ...copy } = existing;
    const created = await db.template.create({
      data: { ...copy, name: `${existing.name} (Copy)`, created_at: now, updated_at: now }
    });
    res.status(201).json({
      ...created,
      variables: safeJsonParse(created.variables, []),
      attachments: safeJsonParse(created.attachments_json, [])
    });
  });

  router.delete('/templates/:id', async (req, res) => {
    const db = getDb();
    const info = await db.template.deleteMany({ where: { ...mine(req), id: toId(req.params.id) } });
    if (info.count === 0) return res.status(404).json({ error: 'Template not found.' });
    res.json({ deleted: true });
  });

  router.post('/templates/preview', async (req, res) => {
    const { subject, body_html, body_text, variables } = req.body || {};
    const [account] = await getUserAccounts(req.user.id);
    const rendered = renderTemplate(
      { subject: subject || '', bodyHtml: body_html || '', bodyText: body_text || '' },
      variables || {},
      { sender_name: account?.sender_name || account?.email || req.user.name || 'Your Name' }
    );
    res.json({
      ...rendered,
      detectedVariables: extractVariables(subject, body_html, body_text)
    });
  });

  // ---------------- Contacts & CSV ----------------
  router.get('/contacts', async (req, res) => {
    const db = getDb();
    const rows = await db.contact.findMany({ where: mine(req), orderBy: [{ created_at: 'desc' }, { id: 'asc' }] });
    res.json(
      rows.map((r) => ({
        ...r,
        custom_fields: safeJsonParse(r.custom_fields, {})
      }))
    );
  });

  router.post('/contacts', async (req, res) => {
    const items = Array.isArray(req.body) ? req.body : [req.body];
    const contacts = [];
    for (const item of items) {
      const email = String(item?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) continue;
      contacts.push({
        email,
        name: String(item.name || '').trim(),
        company: String(item.company || '').trim(),
        role: String(item.role || '').trim(),
        tags: String(item.tags || '').trim(),
        custom_fields: JSON.stringify(item.custom_fields || {})
      });
    }
    await saveContacts(req.user.id, contacts);
    res.status(201).json({ saved: contacts.length });
  });

  router.post('/contacts/import-csv', async (req, res) => {
    const { csv, saveToContacts = false } = req.body || {};
    if (!csv || typeof csv !== 'string') {
      return res.status(400).json({ error: 'CSV content is required.' });
    }

    let found;
    try {
      found = readPeople(csv);
    } catch (err) {
      if (!String(err.code || '').startsWith('CSV_')) throw err;
      return res.status(400).json({ error: `Invalid CSV format: ${err.message}` });
    }
    const { people, skipped, repeated } = found;
    if (saveToContacts && people.length) {
      await saveContacts(req.user.id, people.map(({ variables, ...person }) => ({ ...person, custom_fields: JSON.stringify(variables) })));
    }
    res.json({ count: people.length, skipped, repeated, recipients: people });
  });

  router.put('/contacts/:id', async (req, res) => {
    const db = getDb();
    const id = toId(req.params.id);
    const existing = await db.contact.findFirst({ where: { ...mine(req), id } });
    if (!existing) return res.status(404).json({ error: 'Contact not found.' });

    const { email, name, company, role, tags } = req.body || {};
    const nextEmail = email !== undefined ? String(email).trim().toLowerCase() : existing.email;
    if (!nextEmail || !nextEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid email address is required.' });
    }

    const dup = await db.contact.findFirst({ where: { ...mine(req), email: nextEmail, id: { not: id } } });
    if (dup) {
      return res.status(400).json({ error: 'Another contact already uses that email address.' });
    }

    const updated = await db.contact.update({
      where: { id },
      data: {
        email: nextEmail,
        name: name !== undefined ? String(name).trim() : existing.name,
        company: company !== undefined ? String(company).trim() : existing.company,
        role: role !== undefined ? String(role).trim() : existing.role,
        tags: tags !== undefined ? String(tags).trim() : existing.tags
      }
    });
    res.json({ ...updated, custom_fields: safeJsonParse(updated.custom_fields, {}) });
  });

  router.delete('/contacts/:id', async (req, res) => {
    const db = getDb();
    const info = await db.contact.deleteMany({ where: { ...mine(req), id: toId(req.params.id) } });
    if (info.count === 0) return res.status(404).json({ error: 'Contact not found.' });
    res.json({ deleted: true });
  });

  // ---------------- Campaigns ----------------
  router.get('/campaigns', async (req, res) => {
    const db = getDb();
    const rows = (await db.campaign.findMany({ where: myCampaigns(req), include: CAMPAIGN_NAMES, orderBy: NEWEST_CREATED })).map(flattenCampaign);
    res.json(
      rows.map((r) => ({
        ...r,
        attachments: safeJsonParse(r.attachments_json, [])
      }))
    );
  });

  router.get('/campaigns/:id', async (req, res) => {
    const db = getDb();
    const id = toId(req.params.id);
    const found = await db.campaign.findUnique({
      where: { id },
      include: {
        template: { select: { name: true, subject: true, body_html: true } },
        sender_account: CAMPAIGN_NAMES.sender_account,
        recipients: { orderBy: { id: 'asc' } },
        replies: { orderBy: NEWEST_RECEIVED }
      }
    });
    if (!found) return res.status(404).json({ error: 'Campaign not found.' });

    const { recipients, replies, ...rest } = found;
    const campaign = {
      ...flattenCampaign(rest),
      template_subject: found.template?.subject ?? null,
      template_body_html: found.template?.body_html ?? null
    };

    res.json({
      campaign: {
        ...campaign,
        attachments: safeJsonParse(campaign.attachments_json, [])
      },
      recipients: recipients.map((r) => ({
        ...r,
        variables: safeJsonParse(r.variables_json, {})
      })),
      replies
    });
  });

  router.post('/campaigns', async (req, res) => {
    const db = getDb();
    const {
      name,
      template_id,
      sender_account_id,
      subject_override = '',
      body_html_override = '',
      cc = '',
      bcc = '',
      reply_to = '',
      attachments,
      delay_ms,
      recipients = [],
      start_immediately = true
    } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Campaign name is required.' });
    }

    const template = template_id
      ? await db.template.findFirst({ where: { ...mine(req), id: toId(template_id) } })
      : null;

    if (!template && (!subject_override || !body_html_override)) {
      return res.status(400).json({ error: 'Select a template or provide custom subject and body.' });
    }

    const validRecipients = [];
    const seen = new Set();
    for (const r of recipients) {
      const email = String(r?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@') || seen.has(email)) continue;
      seen.add(email);
      validRecipients.push({
        email,
        name: String(r.name || r.variables?.name || '').trim(),
        variables: {
          ...(r.variables || {}),
          email,
          name: String(r.name || r.variables?.name || '').trim(),
          company: String(r.company || r.variables?.company || '').trim(),
          role: String(r.role || r.variables?.role || '').trim()
        }
      });
    }

    if (validRecipients.length === 0) {
      return res.status(400).json({ error: 'Provide at least one valid recipient email address.' });
    }
    if (validRecipients.length > 1 && !req.user.can_send_bulk) {
      return res.status(403).json({ error: 'You can only send to one person at a time. Ask your administrator to change this.' });
    }

    const settings = await getAllSettings(db);
    const allowed = await getUserAccounts(req.user.id, db);
    if (!allowed.length) {
      return res.status(403).json({ error: 'You don’t have an email account to send from yet. Ask your administrator to give you one.' });
    }
    const selectedAccount = sender_account_id ? allowed.find((a) => a.id === toId(sender_account_id)) : allowed[0];
    if (!selectedAccount) {
      return res.status(403).json({ error: 'You can’t send from that email account. Ask your administrator for access.' });
    }
    const effectiveSettings = accountToProviderSettings(selectedAccount, settings);
    const now = new Date().toISOString();
    const wantedDelay = Number(delay_ms ?? (settings.default_delay_ms || 2500));
    const effectiveDelay = Number.isFinite(wantedDelay) ? Math.min(Math.max(0, Math.round(wantedDelay)), MAX_DELAY_MS) : 2500;

    const campAttachments = Array.isArray(attachments)
      ? attachments
      : safeJsonParse(template?.attachments_json, []);

    // The campaign and its people are saved together, or not at all.
    const created = await transaction(async (tx) => {
      const subjectTpl = subject_override || template?.subject || '';
      const htmlTpl = body_html_override || template?.body_html || '';
      const textTpl = body_html_override ? '' : (template?.body_text || '');

      const people = validRecipients.map((r) => {
        const preview = renderTemplate(
          { subject: subjectTpl, bodyHtml: htmlTpl, bodyText: textTpl },
          r.variables,
          {
            email: r.email,
            name: r.name || r.email.split('@')[0],
            sender_name: effectiveSettings.sender_name || effectiveSettings.gmail_user || 'Your Team'
          }
        );
        return {
          email: r.email,
          name: r.name,
          variables_json: JSON.stringify(r.variables),
          rendered_subject: preview.subject,
          rendered_html: preview.html
        };
      });

      const campaign = await tx.campaign.create({
        data: {
          ...mine(req),
          name: String(name).trim(),
          template_id: template ? template.id : null,
          sender_account_id: selectedAccount.id,
          subject_override: String(subject_override || ''),
          body_html_override: String(body_html_override || ''),
          cc: String(cc || '').trim(),
          bcc: String(bcc || '').trim(),
          reply_to: String(reply_to || '').trim(),
          attachments_json: JSON.stringify(campAttachments),
          delay_ms: effectiveDelay,
          total_recipients: people.length,
          provider_mode: effectiveSettings.provider_mode || 'demo',
          created_at: now
        }
      });
      await tx.recipient.createMany({ data: people.map((p) => ({ ...p, campaign_id: campaign.id })) });
      return campaign;
    });

    if (start_immediately) {
      await campaignRunner.startCampaign(created.id);
    }

    res.status(201).json(await db.campaign.findUnique({ where: { id: created.id } }));
  });

  router.post('/campaigns/:id/start', async (req, res) => {
    try {
      const result = await campaignRunner.startCampaign(toId(req.params.id));
      res.json(result);
    } catch (err) {
      if (describeDbError(err)) throw err;
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/campaigns/:id/pause', async (req, res) => {
    res.json(await campaignRunner.pauseCampaign(toId(req.params.id)));
  });

  router.post('/campaigns/:id/cancel', async (req, res) => {
    res.json(await campaignRunner.cancelCampaign(toId(req.params.id)));
  });

  // Leaves the user's lists. The administrator's reports keep it, so what was sent stays on record.
  router.delete('/campaigns/:id', async (req, res) => {
    const id = toId(req.params.id);
    await campaignRunner.cancelCampaign(id);
    await getDb().campaign.updateMany({ where: { id }, data: { deleted_at: new Date().toISOString() } });
    res.json({ deleted: true });
  });

  router.get('/campaigns/:id/export', async (req, res) => {
    const id = toId(req.params.id);
    await sendExport(req, res, 'campaign', `campaign-${id}-report`, () => getDb().recipient.findMany({ where: { campaign_id: id }, orderBy: { id: 'asc' } }));
  });

  // The columns that can be chosen for each file.
  router.get('/export-columns', (req, res) => res.json(columnChoices()));

  // ---------------- Replies & Thread Tracking ----------------
  router.get('/replies', async (req, res) => {
    const db = getDb();
    const { campaign_id, unread_only, search } = req.query;

    const where = { campaign: myCampaigns(req) };
    if (campaign_id) where.campaign_id = toId(campaign_id);
    if (unread_only === '1' || unread_only === 'true') where.is_read = 0;
    if (search) {
      const has = { contains: String(search), mode: 'insensitive' };
      where.OR = [{ from_email: has }, { from_name: has }, { subject: has }, { snippet: has }];
    }

    const found = await db.reply.findMany({ where, include: REPLY_NAMES, orderBy: NEWEST_RECEIVED });
    const rows = found.map(({ campaign, recipient, ...r }) => ({
      ...r,
      campaign_name: campaign.name,
      recipient_name: recipient.name,
      recipient_status: recipient.status
    }));
    res.json(rows);
  });

  // Checks every connected account, but tells users only about their own replies.
  router.post('/replies/sync', async (req, res) => {
    const db = getDb();
    const countMine = () => db.reply.count({ where: { campaign: myCampaigns(req), is_bounce: 0 } });
    const before = await countMine();
    let result;
    try {
      result = await replyTracker.syncReplies();
    } catch (err) {
      console.error('Reply check failed:', err.message);
      return res.status(400).json({ error: 'Replies couldn’t be checked right now. If this keeps happening, tell your administrator.' });
    }
    res.json({ ok: true, syncedAt: result.syncedAt, newReplies: Math.max(0, (await countMine()) - before) });
  });

  router.post('/replies/:id/read', async (req, res) => {
    const isRead = req.body?.is_read === false ? 0 : 1;
    const info = await getDb().reply.updateMany({
      where: { id: toId(req.params.id), campaign: myCampaigns(req) },
      data: { is_read: isRead }
    });
    if (info.count === 0) return res.status(404).json({ error: 'Reply not found.' });
    res.json({ ok: true, is_read: isRead });
  });

  router.post('/recipients/:id/simulate-reply', async (req, res) => {
    // A made-up reply on a real email would make the reports wrong.
    const { campaign } = await getDb().recipient.findUnique({
      where: { id: toId(req.params.id) },
      include: { campaign: { select: { provider_mode: true } } }
    });
    if (campaign.provider_mode !== 'demo') {
      return res.status(400).json({ error: 'Practice replies only work on practice emails.' });
    }
    try {
      const result = await replyTracker.simulateReply(toId(req.params.id), req.body?.message);
      res.json(result);
    } catch (err) {
      if (describeDbError(err)) throw err;
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/recipients/:id/thread', async (req, res) => {
    const db = getDb();
    const found = await db.recipient.findUnique({
      where: { id: toId(req.params.id) },
      include: {
        campaign: { select: { name: true } },
        replies: { orderBy: [{ received_at: 'asc' }, { id: 'asc' }] }
      }
    });
    if (!found) return res.status(404).json({ error: 'Recipient not found.' });

    // Mark replies in this thread as read when opened
    await db.reply.updateMany({ where: { recipient_id: found.id }, data: { is_read: 1 } });

    const { campaign, replies, ...rest } = found;
    const recipient = { ...rest, campaign_name: campaign.name };
    res.json({ recipient, replies });
  });

  // ---------------- Settings & Gmail Auth ----------------
  router.get('/settings', async (req, res) => {
    const settings = await getAllSettings();
    let oauthEmail = '';
    if (settings.google_tokens) {
      try {
        oauthEmail = JSON.parse(settings.google_tokens).email || '';
      } catch {
        oauthEmail = '';
      }
    }

    let msEmail = '';
    if (settings.microsoft_tokens) {
      try {
        msEmail = JSON.parse(settings.microsoft_tokens).email || '';
      } catch {
        msEmail = '';
      }
    }

    res.json({
      provider_mode: settings.provider_mode,
      gmail_user: settings.gmail_user,
      sender_name: settings.sender_name,
      has_app_password: Boolean(settings.gmail_app_password),
      google_client_id: settings.google_client_id,
      has_google_secret: Boolean(settings.google_client_secret),
      google_redirect_uri: settings.google_redirect_uri,
      has_google_tokens: Boolean(settings.google_tokens),
      oauth_email: oauthEmail,
      microsoft_client_id: settings.microsoft_client_id,
      has_microsoft_secret: Boolean(settings.microsoft_client_secret),
      microsoft_tenant_id: settings.microsoft_tenant_id || 'common',
      microsoft_redirect_uri: settings.microsoft_redirect_uri,
      has_microsoft_tokens: Boolean(settings.microsoft_tokens),
      microsoft_email: msEmail,
      auto_sync_minutes: Number(settings.auto_sync_minutes || 2),
      default_delay_ms: Number(settings.default_delay_ms || 2500),
      last_reply_sync_at: settings.last_reply_sync_at,
      public_base_url: settings.public_base_url || '',
      open_tracking: tracking.trackingStatus(settings)
    });
  });

  router.put('/settings', async (req, res) => {
    const body = req.body || {};
    const updates = {};

    const directFields = [
      'provider_mode',
      'gmail_user',
      'sender_name',
      'google_client_id',
      'google_redirect_uri',
      'microsoft_client_id',
      'microsoft_tenant_id',
      'microsoft_redirect_uri',
      'auto_sync_minutes',
      'default_delay_ms',
      'public_base_url'
    ];
    for (const key of directFields) {
      if (body[key] !== undefined) {
        updates[key] = String(body[key]).trim();
      }
    }
    if (body.gmail_app_password) {
      updates.gmail_app_password = String(body.gmail_app_password).replace(/\s+/g, '');
    }
    if (body.google_client_secret) {
      updates.google_client_secret = String(body.google_client_secret).trim();
    }
    if (body.microsoft_client_secret) {
      updates.microsoft_client_secret = String(body.microsoft_client_secret).trim();
    }

    if (updates.public_base_url) {
      updates.public_base_url = updates.public_base_url.replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(updates.public_base_url)) updates.public_base_url = `https://${updates.public_base_url}`;
    }
    await updateSettings(updates);
    if (onSettingsUpdated) await onSettingsUpdated();

    res.json({ ok: true });
  });

  router.post('/settings/test-connection', async (req, res) => {
    try {
      const result = await gmailProvider.verifyConnection(await getAllSettings());
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  // ---------------- Sender Accounts ----------------
  router.get('/accounts', async (req, res) => {
    if (req.user.role === 'admin') return res.json((await getSenderAccounts()).map(sanitizeAccount));
    res.json((await getUserAccounts(req.user.id)).map(describeAccount));
  });

  router.post('/accounts', async (req, res) => {
    const db = getDb();
    const body = req.body || {};
    const providerType = String(body.provider_type || 'smtp_pop3').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const label = String(body.label || `${providerType}: ${email || 'Account'}`).trim();
    const senderName = String(body.sender_name || '').trim();
    const isDefault = body.is_default ? 1 : 0;

    if (!['demo', 'oauth2', 'outlook_oauth2', 'app_password', 'smtp_pop3'].includes(providerType)) {
      return res.status(400).json({ error: 'Invalid provider type.' });
    }
    if (!['demo', 'oauth2', 'outlook_oauth2'].includes(providerType) && !email) {
      return res.status(400).json({ error: 'Email address is required.' });
    }

    const config = buildAccountConfig(providerType, body, {});
    const now = new Date().toISOString();

    const { id } = await transaction(async (tx) => {
      if (isDefault) await clearDefaultAccount(tx);
      return tx.senderAccount.create({
        data: {
          label,
          provider_type: providerType,
          email,
          sender_name: senderName,
          config_json: JSON.stringify(config),
          is_default: isDefault,
          created_at: now
        }
      });
    });

    if (onSettingsUpdated) await onSettingsUpdated();
    const created = await getSenderAccountById(id, db);
    res.status(201).json(sanitizeAccount(created));
  });

  router.put('/accounts/:id', async (req, res) => {
    const db = getDb();
    const id = toId(req.params.id);
    const body = req.body || {};

    const found = await transaction(async (tx) => {
      await lockAccounts(tx);
      const existing = await getSenderAccountById(id, tx);
      if (!existing) return false;
      if (body.is_default) await clearDefaultAccount(tx);

      const providerType = body.provider_type ? String(body.provider_type).trim() : existing.provider_type;
      const email = body.email !== undefined ? String(body.email).trim().toLowerCase() : existing.email;
      const label = body.label !== undefined ? String(body.label).trim() : existing.label;
      const senderName = body.sender_name !== undefined ? String(body.sender_name).trim() : existing.sender_name;
      const nextConfig = buildAccountConfig(providerType, body, existing.config || {});

      await tx.senderAccount.update({
        where: { id },
        data: {
          label,
          provider_type: providerType,
          email,
          sender_name: senderName,
          config_json: JSON.stringify(nextConfig),
          ...(body.is_default !== undefined ? { is_default: body.is_default ? 1 : 0 } : {})
        }
      });
      return true;
    });
    if (!found) return res.status(404).json({ error: 'Sender account not found.' });

    if (onSettingsUpdated) await onSettingsUpdated();
    const updated = await getSenderAccountById(id, db);
    res.json(sanitizeAccount(updated));
  });

  router.post('/accounts/:id/default', async (req, res) => {
    const db = getDb();
    const existing = await getSenderAccountById(toId(req.params.id), db);
    if (!existing) return res.status(404).json({ error: 'Sender account not found.' });

    await transaction(async (tx) => {
      await clearDefaultAccount(tx);
      await tx.senderAccount.updateMany({ where: { id: existing.id }, data: { is_default: 1 } });
    });
    res.json({ ok: true });
  });

  router.post('/accounts/:id/test', async (req, res) => {
    try {
      const db = getDb();
      const account = await getSenderAccountById(toId(req.params.id), db);
      if (!account) return res.status(404).json({ ok: false, message: 'Sender account not found.' });
      const effective = accountToProviderSettings(account, await getAllSettings(db));
      const result = await gmailProvider.verifyConnection(effective);
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(400).json({ ok: false, message: err.message });
    }
  });

  router.get('/accounts/:id/auth/google', async (req, res) => {
    try {
      const id = toId(req.params.id);
      const account = await getSenderAccountById(id);
      if (!account) return res.status(404).json({ error: 'Sender account not found.' });
      const url = gmailProvider.getGoogleAuthUrl(await getAllSettings(), `account:${id}`);
      res.json({ url });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/accounts/:id/auth/microsoft', async (req, res) => {
    try {
      const id = toId(req.params.id);
      const account = await getSenderAccountById(id);
      if (!account) return res.status(404).json({ error: 'Sender account not found.' });
      const url = outlookProvider.getMicrosoftAuthUrl(await getAllSettings(), `account:${id}`);
      res.json({ url });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.delete('/accounts/:id', async (req, res) => {
    const db = getDb();
    const id = toId(req.params.id);
    const info = await db.senderAccount.deleteMany({ where: { id: toId(req.params.id) } });
    if (info.count === 0) return res.status(404).json({ error: 'Sender account not found.' });
    res.json({ deleted: true });
  });

  router.get('/auth/google', async (req, res) => {
    try {
      const url = gmailProvider.getGoogleAuthUrl(await getAllSettings());
      res.json({ url });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/auth/google/callback', async (req, res) => {
    try {
      const code = req.query.code;
      if (!code) return res.status(400).send('Missing OAuth code.');
      const stateStr = String(req.query.state || '');
      const match = stateStr.match(/^account:(\d+)$/);
      const accountId = match ? Number(match[1]) : null;
      await gmailProvider.exchangeGoogleCode(String(code), await getAllSettings(), accountId);
      if (onSettingsUpdated) await onSettingsUpdated();
      res.redirect('/?view=settings&oauth=connected');
    } catch (err) {
      res.redirect(`/?view=settings&oauth_error=${encodeURIComponent(err.message)}`);
    }
  });

  router.post('/auth/google/disconnect', async (req, res) => {
    await updateSettings({ google_tokens: '', provider_mode: 'demo' });
    res.json({ ok: true });
  });

  router.get('/auth/microsoft', async (req, res) => {
    try {
      const url = outlookProvider.getMicrosoftAuthUrl(await getAllSettings());
      res.json({ url });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/auth/microsoft/callback', async (req, res) => {
    try {
      if (req.query.error) {
        const msg = req.query.error_description || req.query.error;
        return res.redirect(`/?view=settings&oauth_error=${encodeURIComponent(String(msg))}`);
      }
      const code = req.query.code;
      if (!code) return res.status(400).send('Missing Microsoft OAuth code.');
      const stateStr = String(req.query.state || '');
      const match = stateStr.match(/^account:(\d+)$/);
      const accountId = match ? Number(match[1]) : null;
      await outlookProvider.exchangeMicrosoftCode(String(code), await getAllSettings(), accountId);
      if (onSettingsUpdated) await onSettingsUpdated();
      res.redirect('/?view=settings&oauth=microsoft_connected');
    } catch (err) {
      res.redirect(`/?view=settings&oauth_error=${encodeURIComponent(err.message)}`);
    }
  });

  router.post('/auth/microsoft/disconnect', async (req, res) => {
    await updateSettings({ microsoft_tokens: '' });
    res.json({ ok: true });
  });

  return router;
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

// Only one account can be the default. The lock makes two people switching at once take turns.
async function clearDefaultAccount(tx) {
  await lockAccounts(tx);
  await tx.senderAccount.updateMany({ where: { is_default: 1 }, data: { is_default: 0 } });
}

function buildAccountConfig(providerType, body, existingCfg = {}) {
  const cfg = { ...existingCfg };
  if (providerType === 'app_password') {
    if (body.password) cfg.password = String(body.password).replace(/\s+/g, '');
  } else if (providerType === 'smtp_pop3') {
    if (body.smtp_host !== undefined) cfg.smtp_host = String(body.smtp_host).trim();
    if (body.smtp_port !== undefined) cfg.smtp_port = Number(body.smtp_port || 465);
    if (body.smtp_secure !== undefined) cfg.smtp_secure = Boolean(body.smtp_secure);
    if (body.smtp_user !== undefined) cfg.smtp_user = String(body.smtp_user).trim();
    if (body.smtp_password) cfg.smtp_password = String(body.smtp_password);
    if (body.password && !body.smtp_password) cfg.smtp_password = String(body.password);

    if (body.inbound_protocol !== undefined) cfg.inbound_protocol = String(body.inbound_protocol || 'pop3').toLowerCase();
    if (body.inbound_host !== undefined) cfg.inbound_host = String(body.inbound_host).trim();
    if (body.inbound_port !== undefined) cfg.inbound_port = Number(body.inbound_port || 995);
    if (body.inbound_secure !== undefined) cfg.inbound_secure = Boolean(body.inbound_secure);
    if (body.inbound_user !== undefined) cfg.inbound_user = String(body.inbound_user).trim();
    if (body.inbound_password) cfg.inbound_password = String(body.inbound_password);
  }
  return cfg;
}

// What a user may know about an account: no servers, sign-in names or passwords.
function describeAccount({ id, label, provider_type, email, sender_name }) {
  return { id, label, provider_type, email, sender_name };
}

function sanitizeAccount(acct) {
  if (!acct) return null;
  const cfg = acct.config || {};
  return {
    id: acct.id,
    label: acct.label,
    provider_type: acct.provider_type,
    email: acct.email,
    sender_name: acct.sender_name,
    is_default: Boolean(acct.is_default),
    created_at: acct.created_at,
    has_password: Boolean(cfg.password || cfg.smtp_password),
    has_google_tokens: Boolean(cfg.google_tokens),
    has_microsoft_tokens: Boolean(cfg.microsoft_tokens),
    smtp_host: cfg.smtp_host || '',
    smtp_port: cfg.smtp_port || 465,
    smtp_secure: cfg.smtp_secure !== undefined ? Boolean(cfg.smtp_secure) : true,
    smtp_user: cfg.smtp_user || acct.email || '',
    inbound_protocol: cfg.inbound_protocol || 'pop3',
    inbound_host: cfg.inbound_host || '',
    inbound_port: cfg.inbound_port || 995,
    inbound_secure: cfg.inbound_secure !== undefined ? Boolean(cfg.inbound_secure) : true,
    inbound_user: cfg.inbound_user || cfg.smtp_user || acct.email || ''
  };
}

module.exports = { createApiRouter };
