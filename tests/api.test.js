process.env.NODE_ENV = 'test';
delete process.env.GMAIL_USER;
delete process.env.GMAIL_APP_PASSWORD;
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.MICROSOFT_CLIENT_ID;
delete process.env.MICROSOFT_CLIENT_SECRET;

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { extractVariables, renderTemplate } = require('../src/services/templateEngine');
const { matchReplyToRecipient, recordReplyMatch } = require('../src/services/replyTracker');
const { fetchNewPop3Messages } = require('../src/services/pop3Client');
const { normalizeParsedInboundMessage, buildRawMimeMessage } = require('../src/services/gmailProvider');
const {
  getMicrosoftAuthUrl,
  sendEmailViaMicrosoftGraph,
  fetchRepliesViaMicrosoftGraph
} = require('../src/services/outlookProvider');
const { createApp } = require('../src/server');
const { closeDb, getDb } = require('../src/db');
const { createPrisma } = require('../src/prisma');
const { createTestSchema } = require('./testDb');

test('templateEngine extracts variables and renders personalized emails safely', () => {
  const vars = extractVariables('Hello {{name}}', '<p>Welcome to {{company}}, {{first_name}}!</p>');
  assert.deepEqual(vars, ['name', 'company', 'first_name']);

  const rendered = renderTemplate(
    {
      subject: 'Hi {{first_name}}',
      bodyHtml: '<p>Hello {{name}} at {{company}}</p>'
    },
    { name: 'Alice <script>alert(1)</script>', company: 'Acme & Co' }
  );

  assert.equal(rendered.subject, 'Hi Alice');
  assert.match(rendered.html, /&lt;script&gt;/);
  assert.match(rendered.html, /Acme &amp; Co/);
  assert.equal(rendered.text, 'Hello Alice <script>alert(1)</script> at Acme & Co');
});

test('replyTracker matches replies by threadId, In-Reply-To, and email fallback', () => {
  const recipients = [
    {
      id: 1,
      email: 'alice@gmail.com',
      thread_id: 'thr-100',
      rfc_message_id: '<msg-1@local>',
      message_id: 'id-1',
      rendered_subject: 'Hello Alice',
      sent_at: '2026-01-01T10:00:00.000Z'
    },
    {
      id: 2,
      email: 'bob@gmail.com',
      thread_id: '',
      rfc_message_id: '<msg-2@local>',
      message_id: 'id-2',
      rendered_subject: 'Hello Bob',
      sent_at: '2026-01-01T11:00:00.000Z'
    }
  ];

  const byThread = matchReplyToRecipient({ threadId: 'thr-100', fromEmail: 'other@gmail.com' }, recipients);
  assert.equal(byThread.id, 1);

  const byHeader = matchReplyToRecipient({ inReplyTo: '<msg-2@local>', fromEmail: 'bob@gmail.com' }, recipients);
  assert.equal(byHeader.id, 2);

  const byEmail = matchReplyToRecipient({ fromEmail: 'bob@gmail.com', subject: 'Re: Hello Bob' }, recipients);
  assert.equal(byEmail.id, 2);
});

async function setupAdminCookie(baseUrl) {
  const res = await globalThis.fetch(`${baseUrl}/api/session/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Admin', email: 'admin@example.com', password: 'Passw0rd123' })
  });
  assert.equal(res.status, 201);
  return res.headers.get('set-cookie').split(';')[0];
}

// Creates an administrator and a user who may send from every account, to as many people as they like.
async function setupUserCookie(baseUrl) {
  const admin = await setupAdminCookie(baseUrl);
  const asAdmin = (path, method = 'GET', body) =>
    globalThis.fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', cookie: admin },
      body: body && JSON.stringify(body)
    });
  const accounts = async () => (await (await asAdmin('/api/accounts')).json()).map((a) => a.id);
  const login = { email: 'user@example.com', password: 'Passw0rd123' };
  const created = await asAdmin('/api/users', 'POST', {
    ...login,
    name: 'User',
    role: 'user',
    can_send_bulk: true,
    account_ids: await accounts()
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const res = await globalThis.fetch(`${baseUrl}/api/session/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(login)
  });
  return {
    cookie: res.headers.get('set-cookie').split(';')[0],
    userId: id,
    asAdmin,
    allowAllAccounts: async () => asAdmin(`/api/users/${id}`, 'PUT', { account_ids: await accounts() })
  };
}

test('end-to-end campaign sending, reply tracking, and dashboard metrics', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailpulse-test-'));
  const testDb = await createTestSchema();
  process.env.ATTACHMENTS_DIR = path.join(tmpDir, 'attachments');

  const app = await createApp(testDb.options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const { cookie, asAdmin, allowAllAccounts } = await setupUserCookie(baseUrl);
  const fetch = (url, opts = {}) =>
    globalThis.fetch(url, { ...opts, headers: { ...(opts.headers || {}), cookie } });

  try {
    // 1. Seeded templates exist
    const tplRes = await fetch(`${baseUrl}/api/templates`);
    assert.equal(tplRes.status, 200);
    const templates = await tplRes.json();
    assert.ok(templates.length >= 3);

    // 2. Create a custom template
    const createTplRes = await fetch(`${baseUrl}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test Launch Template',
        subject: 'Hey {{name}} from {{company}}',
        body_html: '<p>Hi {{name}}, checking in on {{company}}.</p>',
        category: 'Test'
      })
    });
    assert.equal(createTplRes.status, 201);
    const createdTpl = await createTplRes.json();
    assert.deepEqual(createdTpl.variables, ['name', 'company']);

    // 3. Import CSV contacts
    const csvRes = await fetch(`${baseUrl}/api/contacts/import-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        csv: 'email,name,company\nalice@gmail.com,Alice,Alpha Corp\nbob@gmail.com,Bob,Beta LLC',
        saveToContacts: true
      })
    });
    assert.equal(csvRes.status, 200);
    const csvData = await csvRes.json();
    assert.equal(csvData.count, 2);
    const readCsv = async (csv) => {
      const res = await fetch(`${baseUrl}/api/contacts/import-csv`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv }) });
      return { status: res.status, ...(await res.json()) };
    };
    const messy = await readCsv('\uFEFFFull Name;E-mail ID;Designation;City\nAsha;ASHA@x.com;Buyer;Pune\nNobody;not an email;;\n;;;\nAsha again;asha@x.com;;\nRavi;ravi@x.com');
    assert.deepEqual([messy.count, messy.skipped, messy.repeated], [2, 1, 1]);
    assert.deepEqual(messy.recipients[0].variables, { 'full name': 'Asha', 'e-mail id': 'ASHA@x.com', designation: 'Buyer', city: 'Pune', email: 'asha@x.com', name: 'Asha', company: '', role: 'Buyer' });
    const untitled = await readCsv('meera@x.com,Meera,Shop');
    assert.deepEqual([untitled.recipients[0].name, untitled.recipients[0].company], ['Meera', 'Shop']);
    const noEmail = await readCsv('name,phone\nAsha,123');
    assert.equal(noEmail.status, 400);
    assert.match(noEmail.error, /email column/);
    assert.equal((await readCsv('email,name\n"broken')).status, 400);

    // 4. Create & launch campaign
    const campRes = await fetch(`${baseUrl}/api/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Automated Test Campaign',
        template_id: createdTpl.id,
        delay_ms: 10,
        recipients: csvData.recipients,
        start_immediately: true
      })
    });
    assert.equal(campRes.status, 201);
    const camp = await campRes.json();

    // 5. Poll until completed
    let detail;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 60));
      const dRes = await fetch(`${baseUrl}/api/campaigns/${camp.id}`);
      detail = await dRes.json();
      if (detail.campaign.status === 'completed') break;
    }

    assert.equal(detail.campaign.status, 'completed');
    assert.equal(detail.campaign.sent_count, 2);
    assert.equal(detail.recipients[0].rendered_subject, 'Hey Alice from Alpha Corp');

    // 6. Simulate a reply from Alice
    const simRes = await fetch(`${baseUrl}/api/recipients/${detail.recipients[0].id}/simulate-reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Yes! Let us talk tomorrow at 3pm.' })
    });
    assert.equal(simRes.status, 200);

    // 6b. Record a bounce / Delivery Status Notification for the 2nd recipient
    const bounceRecorded = await recordReplyMatch(detail.recipients[1], {
      messageId: '<bounce-1@googlemail.com>',
      threadId: detail.recipients[1].thread_id,
      fromEmail: 'mailer-daemon@googlemail.com',
      fromName: 'Mail Delivery Subsystem',
      subject: 'Delivery Status Notification (Failure)',
      text: 'Address not found: 550 5.1.1',
      snippet: 'Address not found: 550 5.1.1',
      receivedAt: new Date().toISOString()
    });
    assert.equal(bounceRecorded, true);

    // 7. Verify Dashboard KPIs (1 real reply, 1 bounce marked failed — bounce does NOT inflate reply count)
    const dashRes = await fetch(`${baseUrl}/api/dashboard`);
    const dash = await dashRes.json();
    assert.equal(dash.kpis.totalSent, 1);
    assert.equal(dash.kpis.totalFailed, 1);
    assert.equal(dash.kpis.totalReplied, 1);
    assert.equal(dash.kpis.replyRate, 100);
    assert.equal(dash.kpis.unreadReplies, 2);
    assert.equal(dash.recentReplies.length, 2);
    const bounceItem = dash.recentReplies.find((r) => r.from_email === 'mailer-daemon@googlemail.com');
    assert.equal(bounceItem.is_bounce, 1);

    // 8. Open thread drawer endpoint & verify read state updates
    const threadRes = await fetch(`${baseUrl}/api/recipients/${detail.recipients[0].id}/thread`);
    const thread = await threadRes.json();
    assert.equal(thread.replies.length, 1);
    assert.match(thread.replies[0].body_text, /tomorrow at 3pm/);

    const dashAfter = await (await fetch(`${baseUrl}/api/dashboard`)).json();
    assert.equal(dashAfter.kpis.unreadReplies, 1);

    // 9. Export CSV report
    const exportRes = await fetch(`${baseUrl}/api/campaigns/${camp.id}/export`);
    const exportCsv = await exportRes.text();
    assert.match(exportCsv, /alice@gmail\.com/);
    assert.match(exportCsv, /"Replied"/);
    const choices = await (await fetch(`${baseUrl}/api/export-columns`)).json();
    assert.deepEqual(choices.campaign[0], { key: 'email', title: 'Email' });
    const some = await (await fetch(`${baseUrl}/api/campaigns/${camp.id}/export?columns=replies,email`)).text();
    assert.match(some, /^\uFEFF?"Email","Replies"\r\n"alice@gmail\.com","\d+"/);
    for (const columns of ['', 'email,password_hash', 'constructor']) {
      assert.equal((await fetch(`${baseUrl}/api/campaigns/${camp.id}/export?columns=${columns}`)).status, 400);
    }

    // 10. Sender Accounts CRUD & per-campaign account selection
    const acctRes = await asAdmin('/api/accounts', 'POST', {
        label: 'Rediffmail Test',
        provider_type: 'smtp_pop3',
        email: 'acetech.9090@rediff.com',
        sender_name: 'Ace Rediff',
        smtp_host: 'smtp.rediffmail.com',
        smtp_port: 587,
        smtp_secure: false,
        smtp_user: 'acetech.9090@rediff.com',
        password: 'secret-password',
        inbound_protocol: 'pop3',
        inbound_host: 'pop.rediffmail.com',
        inbound_port: 995,
        inbound_secure: true
    });
    assert.equal(acctRes.status, 201);
    await allowAllAccounts();
    const rediffAcct = await acctRes.json();
    assert.equal(rediffAcct.has_password, true);
    assert.equal(rediffAcct.password, undefined);

    const draftCampRes = await fetch(`${baseUrl}/api/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Rediff Per-Account Campaign',
        template_id: createdTpl.id,
        sender_account_id: rediffAcct.id,
        recipients: [{ email: 'target@gmail.com', name: 'Target' }],
        start_immediately: false
      })
    });
    assert.equal(draftCampRes.status, 201);
    const draftCamp = await draftCampRes.json();
    assert.equal(draftCamp.sender_account_id, rediffAcct.id);
    assert.equal(draftCamp.provider_mode, 'smtp_pop3');

    // 11. Contact edit API (PUT /api/contacts/:id)
    const contactsList = await (await fetch(`${baseUrl}/api/contacts`)).json();
    const aliceContact = contactsList.find((c) => c.email === 'alice@gmail.com');
    assert.ok(aliceContact);
    const editContactRes = await fetch(`${baseUrl}/api/contacts/${aliceContact.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice.updated@gmail.com',
        name: 'Alice Updated',
        company: 'Acme Global',
        role: 'VP Sales'
      })
    });
    assert.equal(editContactRes.status, 200);
    const editedContact = await editContactRes.json();
    assert.equal(editedContact.email, 'alice.updated@gmail.com');
    assert.equal(editedContact.role, 'VP Sales');

    // 12. Attachment upload, template attachment persistence, CC/BCC/Reply-To & MIME building
    const uploadRes = await fetch(`${baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'brochure.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('SpaceTech Dubai Brochure').toString('base64')
      })
    });
    assert.equal(uploadRes.status, 201);
    const uploadedAtt = await uploadRes.json();
    assert.equal(uploadedAtt.originalName, 'brochure.txt');

    const tplWithAttRes = await fetch(`${baseUrl}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Template With Brochure',
        subject: 'Proposal for {{name}}',
        body_html: '<p>Hi {{name}}, please see attached.</p>',
        attachments: [uploadedAtt]
      })
    });
    assert.equal(tplWithAttRes.status, 201);
    const tplWithAtt = await tplWithAttRes.json();
    assert.equal(tplWithAtt.attachments.length, 1);

    const campWithExtrasRes = await fetch(`${baseUrl}/api/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Full Features Campaign',
        template_id: tplWithAtt.id,
        cc: 'manager@example.com',
        bcc: 'audit@example.com',
        reply_to: 'replies@example.com',
        recipients: [{ email: 'lead@example.com', name: 'Lead' }],
        start_immediately: false
      })
    });
    assert.equal(campWithExtrasRes.status, 201);
    const campWithExtras = await campWithExtrasRes.json();
    assert.equal(campWithExtras.cc, 'manager@example.com');
    assert.equal(campWithExtras.bcc, 'audit@example.com');
    assert.equal(campWithExtras.reply_to, 'replies@example.com');

    const rawMimeB64Url = buildRawMimeMessage({
      from: 'sender@example.com',
      to: 'lead@example.com',
      cc: 'manager@example.com',
      bcc: 'audit@example.com',
      replyTo: 'replies@example.com',
      subject: 'Proposal',
      html: '<p>Hello</p>',
      text: 'Hello',
      rfcMessageId: '',
      attachments: [uploadedAtt]
    });
    const decodedMime = Buffer.from(rawMimeB64Url.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    assert.match(decodedMime, /Cc: manager@example\.com/);
    assert.match(decodedMime, /Bcc: audit@example\.com/);
    assert.match(decodedMime, /Reply-To: replies@example\.com/);
    assert.match(decodedMime, /multipart\/mixed/);
    assert.match(decodedMime, /filename="brochure\.txt"/);

    // 13. Raw binary upload with inferred MIME types (images, PDFs, any file) & preview endpoint
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const binUploadRes = await fetch(`${baseUrl}/api/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent('photo banner.png'),
        'X-Mime-Type': 'application/octet-stream'
      },
      body: pngBytes
    });
    assert.equal(binUploadRes.status, 201);
    const uploadedImg = await binUploadRes.json();
    assert.equal(uploadedImg.originalName, 'photo banner.png');
    assert.equal(uploadedImg.mimeType, 'image/png');
    assert.ok(uploadedImg.previewUrl.startsWith('/api/uploads/'));

    const previewRes = await fetch(`${baseUrl}${uploadedImg.previewUrl}`);
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.headers.get('content-type'), 'image/png');

    const multiMime = buildRawMimeMessage({
      from: 'sender@example.com',
      to: 'lead@example.com',
      subject: 'Files',
      html: '<p>See attachments</p>',
      text: 'See attachments',
      attachments: [uploadedAtt, uploadedImg]
    });
    const decodedMulti = Buffer.from(multiMime.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    assert.match(decodedMulti, /Content-Type: image\/png; name="photo banner\.png"/);
    assert.match(decodedMulti, /filename="brochure\.txt"/);
  } finally {
    delete process.env.ATTACHMENTS_DIR;
    app.stopBackgroundTasks();
    await new Promise((resolve) => server.close(resolve));
    await closeDb();
    await testDb.drop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('pop3Client fetches new messages and deduplicates via UIDL', async () => {
  const testDb = await createTestSchema();
  const db = createPrisma(testDb.options);

  const sampleMime = [
    'From: Alice <alice@gmail.com>',
    'To: acetech.9090@rediff.com',
    'Subject: Re: Hello',
    'Message-ID: <reply-101@gmail.com>',
    'In-Reply-To: <orig-101@local>',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Count me in!'
  ].join('\r\n');

  const server = net.createServer((socket) => {
    socket.write('+OK Mock POP3 ready\r\n');
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      while (buf.includes('\r\n')) {
        const idx = buf.indexOf('\r\n');
        const cmd = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 2);
        if (cmd.startsWith('USER ') || cmd.startsWith('PASS ')) {
          socket.write('+OK\r\n');
        } else if (cmd === 'UIDL') {
          socket.write('+OK\r\n1 uid-abc-1\r\n.\r\n');
        } else if (cmd === 'RETR 1') {
          socket.write(`+OK\r\n${sampleMime}\r\n.\r\n`);
        } else if (cmd === 'QUIT') {
          socket.write('+OK bye\r\n');
          socket.end();
        } else {
          socket.write('-ERR unknown\r\n');
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const first = await fetchNewPop3Messages({
      accountKey: 'acct_test',
      host: '127.0.0.1',
      port,
      secure: false,
      user: 'acetech.9090@rediff.com',
      password: 'pw',
      db
    });
    assert.equal(first.length, 1);
    assert.equal(first[0].fromEmail, 'alice@gmail.com');
    assert.equal(first[0].inReplyTo, '<orig-101@local>');
    assert.match(first[0].text, /Count me in/);

    // Second sync should see uid-abc-1 is already recorded and return 0
    const second = await fetchNewPop3Messages({
      accountKey: 'acct_test',
      host: '127.0.0.1',
      port,
      secure: false,
      user: 'acetech.9090@rediff.com',
      password: 'pw',
      db
    });
    assert.equal(second.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await db.$disconnect();
    await testDb.drop();
  }
});

test('outlookProvider generates auth URL, sends via Graph draft+send, and parses replies', async () => {
  const url = getMicrosoftAuthUrl(
    {
      microsoft_client_id: 'ms-client-123',
      microsoft_client_secret: 'ms-secret-456',
      microsoft_tenant_id: 'common',
      microsoft_redirect_uri: 'http://localhost:3000/api/auth/microsoft/callback'
    },
    'account:9'
  );
  assert.match(url, /^https:\/\/login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/authorize/);
  assert.match(url, /state=account%3A9/);
  assert.match(url, /Mail\.Send/);

  const origFetch = global.fetch;
  const calls = [];
  global.fetch = async (targetUrl, opts = {}) => {
    calls.push({ url: String(targetUrl), method: opts.method || 'GET' });
    if (String(targetUrl).endsWith('/me/messages') && opts.method === 'POST') {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: 'draft-msg-1',
          conversationId: 'conv-xyz-1',
          internetMessageId: '<out-1@outlook.com>'
        })
      };
    }
    if (String(targetUrl).includes('/me/messages/draft-msg-1/send')) {
      return { ok: true, status: 202, json: async () => ({}) };
    }
    if (String(targetUrl).includes('/me/mailFolders/Inbox/messages')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          value: [
            {
              id: 'in-1',
              conversationId: 'conv-xyz-1',
              internetMessageId: '<reply-1@gmail.com>',
              internetMessageHeaders: [{ name: 'In-Reply-To', value: '<out-1@outlook.com>' }],
              from: { emailAddress: { address: 'prospect@gmail.com', name: 'Prospect' } },
              subject: 'Re: Hello',
              bodyPreview: 'Yes, let us talk!',
              body: { contentType: 'Text', content: 'Yes, let us talk!' },
              receivedDateTime: '2026-12-15T10:00:00Z'
            }
          ]
        })
      };
    }
    throw new Error(`Unexpected fetch: ${targetUrl}`);
  };

  try {
    const fakeSettings = {
      microsoft_tokens: JSON.stringify({
        access_token: 'tok-abc',
        expires_at: Date.now() + 3600000,
        email: 'user@outlook.com'
      })
    };

    const sendRes = await sendEmailViaMicrosoftGraph(
      { to: 'prospect@gmail.com', subject: 'Hello', html: '<p>Hi</p>', text: 'Hi' },
      fakeSettings
    );
    assert.equal(sendRes.mode, 'outlook_oauth2');
    assert.equal(sendRes.threadId, 'conv-xyz-1');
    assert.equal(sendRes.rfcMessageId, '<out-1@outlook.com>');

    const replies = await fetchRepliesViaMicrosoftGraph(fakeSettings, ['conv-xyz-1']);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].fromEmail, 'prospect@gmail.com');
    assert.equal(replies[0].threadId, 'conv-xyz-1');
    assert.equal(replies[0].inReplyTo, '<out-1@outlook.com>');
    assert.equal(calls.length, 3);
  } finally {
    global.fetch = origFetch;
  }
});

test('normalizeParsedInboundMessage extracts plain text from HTML-only IMAP replies', () => {
  const out = normalizeParsedInboundMessage(
    {
      from: { value: [{ address: 'Client@Example.com', name: 'Client' }] },
      subject: 'Re: Proposal',
      text: '',
      html: '<p>Hi Tejas,</p><p>Please share pricing details.</p>',
      inReplyTo: '<orig@mailpulse>',
      references: '<orig@mailpulse>',
      date: new Date('2026-12-16T10:00:00Z')
    },
    'imap-99'
  );

  assert.equal(out.fromEmail, 'client@example.com');
  assert.equal(out.messageId, 'imap-99');
  assert.deepEqual(out.references, ['<orig@mailpulse>']);
  assert.match(out.text, /Please share pricing details\./);
  assert.match(out.snippet, /Hi Tejas, Please share pricing details\./);
});


async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailpulse-auth-'));
  process.env.ATTACHMENTS_DIR = path.join(tmpDir, 'attachments');
  const testDb = await createTestSchema();
  const app = await createApp(testDb.options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const stop = async () => {
    app.stopBackgroundTasks();
    await new Promise((resolve) => server.close(resolve));
    await closeDb();
    await testDb.drop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { baseUrl, stop };
}

const jsonPost = (url, body, headers = {}) =>
  globalThis.fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });

test('authentication: setup, login, lockout, protected API, team management', async () => {
  const { baseUrl, stop } = await startTestServer();
  try {
    // Everything is locked until someone signs in
    assert.equal((await globalThis.fetch(`${baseUrl}/api/dashboard`)).status, 401);
    const status = await (await globalThis.fetch(`${baseUrl}/api/session/status`)).json();
    assert.equal(status.setupRequired, true);
    assert.equal(status.user, null);

    // Weak password is rejected
    const weak = await jsonPost(`${baseUrl}/api/session/setup`, { email: 'boss@example.com', password: 'short' });
    assert.equal(weak.status, 400);

    const setup = await jsonPost(`${baseUrl}/api/session/setup`, {
      name: 'Boss',
      email: 'Boss@Example.com',
      password: 'Sup3rSecret'
    });
    assert.equal(setup.status, 201);
    const cookie = setup.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    const authHeaders = { cookie: cookie.split(';')[0] };

    // Setup can only happen once
    const again = await jsonPost(`${baseUrl}/api/session/setup`, { email: 'x@example.com', password: 'Another123' });
    assert.equal(again.status, 403);

    assert.equal((await globalThis.fetch(`${baseUrl}/api/reports/overview`, { headers: authHeaders })).status, 200);

    // Cross-site writes are blocked
    const evil = await jsonPost(`${baseUrl}/api/templates`, { name: 'x' }, { ...authHeaders, origin: 'http://evil.example' });
    assert.equal(evil.status, 403);

    // Add a team member, who cannot manage users
    const add = await jsonPost(
      `${baseUrl}/api/users`,
      { name: 'Sam', email: 'sam@example.com', password: 'SamPass123' },
      authHeaders
    );
    assert.equal(add.status, 201);
    const sam = await jsonPost(`${baseUrl}/api/session/login`, { email: 'sam@example.com', password: 'SamPass123' });
    assert.equal(sam.status, 200);
    const samHeaders = { cookie: sam.headers.get('set-cookie').split(';')[0] };
    assert.equal((await globalThis.fetch(`${baseUrl}/api/users`, { headers: samHeaders })).status, 403);

    // Wrong password x5 locks the account for a while, even with the right password after
    for (let i = 0; i < 5; i++) {
      const bad = await jsonPost(`${baseUrl}/api/session/login`, { email: 'boss@example.com', password: 'nope' });
      assert.equal(bad.status, 401);
    }
    const locked = await jsonPost(`${baseUrl}/api/session/login`, { email: 'boss@example.com', password: 'Sup3rSecret' });
    assert.equal(locked.status, 429);

    // Logout kills the session
    await jsonPost(`${baseUrl}/api/session/logout`, {}, samHeaders);
    assert.equal((await globalThis.fetch(`${baseUrl}/api/dashboard`, { headers: samHeaders })).status, 401);
  } finally {
    await stop();
  }
});

test('open tracking: pixel is public, records opens once sent, ignores scanner hits and bad tokens', async () => {
  const { baseUrl, stop } = await startTestServer();
  try {
    const { cookie, userId, asAdmin } = await setupUserCookie(baseUrl);
    const authHeaders = { cookie };
    const db = getDb();
    const { id: campId } = await db.campaign.create({
      data: { user_id: userId, name: 'T', status: 'completed', created_at: new Date().toISOString() }
    });
    const longAgo = new Date(Date.now() - 3600000).toISOString();
    const token = 'a'.repeat(32);
    const freshToken = 'b'.repeat(32);
    await db.recipient.createMany({
      data: [
        { campaign_id: campId, email: 'a@x.com', status: 'sent', sent_at: longAgo, tracking_token: token },
        { campaign_id: campId, email: 'b@x.com', status: 'sent', sent_at: new Date().toISOString(), tracking_token: freshToken }
      ]
    });

    const px = await globalThis.fetch(`${baseUrl}/t/o/${token}.gif`);
    assert.equal(px.status, 200);
    assert.equal(px.headers.get('content-type'), 'image/gif');
    await globalThis.fetch(`${baseUrl}/t/o/${token}.gif`);
    await globalThis.fetch(`${baseUrl}/t/o/${freshToken}.gif`); // within scanner window: ignored
    const bad = await globalThis.fetch(`${baseUrl}/t/o/${'c'.repeat(32)}.gif`); // unknown token still returns an image
    assert.equal(bad.status, 200);

    const detail = await (await globalThis.fetch(`${baseUrl}/api/campaigns/${campId}`, { headers: authHeaders })).json();
    const a = detail.recipients.find((r) => r.email === 'a@x.com');
    const b = detail.recipients.find((r) => r.email === 'b@x.com');
    assert.equal(a.open_count, 2);
    assert.ok(a.first_opened_at);
    assert.equal(b.open_count, 0);
    assert.equal(detail.campaign.opened_count, 1);

    const dash = await (await globalThis.fetch(`${baseUrl}/api/dashboard`, { headers: authHeaders })).json();
    assert.equal(dash.kpis.totalOpened, 1);
    assert.equal(dash.openTracking.enabled, false); // no public URL configured yet

    // localhost is not a usable public address; a real https address is
    await asAdmin('/api/settings', 'PUT', { public_base_url: 'http://localhost:3000' });
    let d2 = await (await globalThis.fetch(`${baseUrl}/api/dashboard`, { headers: authHeaders })).json();
    assert.equal(d2.openTracking.enabled, false);
    await asAdmin('/api/settings', 'PUT', { public_base_url: 'mail.example.com/' });
    d2 = await (await globalThis.fetch(`${baseUrl}/api/dashboard`, { headers: authHeaders })).json();
    assert.equal(d2.openTracking.enabled, true);
    assert.equal(d2.openTracking.baseUrl, 'https://mail.example.com');
  } finally {
    await stop();
  }
});

test('tracking.injectPixel adds the pixel before </body> or at the end', () => {
  const { injectPixel } = require('../src/services/tracking');
  const withBody = injectPixel('<html><body><p>Hi</p></body></html>', 'tok', 'https://x.com');
  assert.match(withBody, /<img src="https:\/\/x\.com\/t\/o\/tok\.gif"[^>]*\/><\/body>/);
  assert.match(injectPixel('<p>Hi</p>', 'tok', 'https://x.com'), /<p>Hi<\/p><img src=/);
  assert.equal(injectPixel('<p>Hi</p>', 'tok', ''), '<p>Hi</p>');
});

test('things that happen at the same time do not trip over each other', async () => {
  const { baseUrl, stop } = await startTestServer();
  try {
    // Two people finishing first-time setup together: only one becomes the administrator
    const setups = await Promise.all(
      ['one', 'two', 'three', 'four'].map((n) =>
        jsonPost(`${baseUrl}/api/session/setup`, { email: `${n}@example.com`, password: 'Passw0rd123' })
      )
    );
    assert.deepEqual(setups.map((r) => r.status).sort(), [201, 403, 403, 403]);
    const auth = { cookie: setups.find((r) => r.status === 201).headers.get('set-cookie').split(';')[0] };
    const adminAuth = { ...auth };
    const [{ id: demoId }] = await (await globalThis.fetch(`${baseUrl}/api/accounts`, { headers: adminAuth })).json();
    await jsonPost(
      `${baseUrl}/api/users`,
      { email: 'u@example.com', password: 'Passw0rd123', can_send_bulk: true, account_ids: [demoId] },
      adminAuth
    );
    const login = await jsonPost(`${baseUrl}/api/session/login`, { email: 'u@example.com', password: 'Passw0rd123' });
    auth.cookie = login.headers.get('set-cookie').split(';')[0];
    const post = (p, body = {}) => jsonPost(`${baseUrl}${p}`, body, auth);
    const get = async (p) => (await globalThis.fetch(`${baseUrl}${p}`, { headers: auth })).json();

    // Pressing start several times never sends anyone two emails
    const recipients = Array.from({ length: 12 }, (_, i) => ({ email: `p${i}@example.com` }));
    const make = async (extra = {}) =>
      (
        await post('/api/campaigns', {
          name: 'Race',
          subject_override: 'Hi',
          body_html_override: '<p>Hi</p>',
          recipients,
          delay_ms: 0,
          start_immediately: false,
          ...extra
        })
      ).json();
    const waitFor = async (id, status) => {
      for (let i = 0; i < 100; i++) {
        const d = await get(`/api/campaigns/${id}`);
        if (d.campaign.status === status) return d;
        await new Promise((r) => setTimeout(r, 50));
      }
      return get(`/api/campaigns/${id}`);
    };
    const gmailProvider = require('../src/services/gmailProvider');
    const realSend = gmailProvider.sendEmail;
    const sentTo = [];
    gmailProvider.sendEmail = async (msg, settings) => {
      sentTo.push(msg.to);
      return realSend(msg, settings);
    };
    try {
      const camp = await make();
      await Promise.all(Array.from({ length: 6 }, () => post(`/api/campaigns/${camp.id}/start`)));
      const done = await waitFor(camp.id, 'completed');
      assert.equal(done.campaign.status, 'completed');
      assert.equal(done.campaign.sent_count, 12);
      assert.equal(sentTo.length, 12);
      assert.equal(new Set(sentTo).size, 12);

      // Pause, then start again straight away: it carries on to the end
      sentTo.length = 0;
      const second = await make({ delay_ms: 20 });
      await post(`/api/campaigns/${second.id}/start`);
      for (let i = 0; i < 5; i++) {
        await Promise.all([post(`/api/campaigns/${second.id}/pause`), post(`/api/campaigns/${second.id}/start`)]);
      }
      await post(`/api/campaigns/${second.id}/pause`);
      await new Promise((r) => setTimeout(r, 150));
      const paused = await get(`/api/campaigns/${second.id}`);
      assert.equal(paused.campaign.status, 'paused');
      const countWhilePaused = sentTo.length;
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(sentTo.length, countWhilePaused);
      await post(`/api/campaigns/${second.id}/start`);
      assert.equal((await waitFor(second.id, 'completed')).campaign.sent_count, 12);
      assert.equal(new Set(sentTo).size, sentTo.length);

      // The same reply arriving many times is counted once, and different replies all count
      const people = (await get(`/api/campaigns/${camp.id}`)).recipients;
      const reply = (id, who) => ({ messageId: id, fromEmail: who.email, subject: 'Re: Hi', text: 'Yes\u0000 please' });
      const same = await Promise.all(Array.from({ length: 6 }, () => recordReplyMatch(people[0], reply('<same@x>', people[0]))));
      assert.equal(same.filter(Boolean).length, 1);
      await Promise.all(people.slice(1, 9).map((p, i) => recordReplyMatch(p, reply(`<r${i}@x>`, p))));
      const after = await get(`/api/campaigns/${camp.id}`);
      assert.equal(after.campaign.replied_count, 9);
      assert.equal(after.recipients[0].reply_count, 1);
    } finally {
      gmailProvider.sendEmail = realSend;
    }

    // Search ignores capital letters
    assert.equal((await get('/api/replies?search=P0%40EXAMPLE')).length, 1);
    assert.equal((await get('/api/replies?search=yes')).length, 9);
    assert.equal((await get(`/api/replies?search=${encodeURIComponent('\\')}`)).length, 0);

    // Exactly one default account, whatever is clicked at once
    auth.cookie = adminAuth.cookie;
    const ids = [];
    for (const n of [1, 2, 3]) {
      ids.push((await (await post('/api/accounts', { provider_type: 'demo', label: `D${n}`, is_default: true })).json()).id);
    }
    await Promise.all([...ids, ...ids].map((id) => post(`/api/accounts/${id}/default`)));
    assert.equal((await get('/api/accounts')).filter((a) => a.is_default).length, 1);
    const missing = await globalThis.fetch(`${baseUrl}/api/accounts/99999`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...auth },
      body: JSON.stringify({ is_default: true })
    });
    assert.equal(missing.status, 404);
    assert.equal((await get('/api/accounts')).filter((a) => a.is_default).length, 1);

    auth.cookie = login.headers.get('set-cookie').split(';')[0];
    // Odd ids get an answer instead of hanging or crashing the server
    for (const id of ['abc', '1.5', '99999999999999']) {
      const res = await globalThis.fetch(`${baseUrl}/api/campaigns/${id}`, { headers: auth });
      assert.ok([400, 404].includes(res.status), `${id} -> ${res.status}`);
    }
  } finally {
    await stop();
  }
});
