process.env.NODE_ENV = 'test';
for (const key of ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ADMIN_EMAIL', 'ADMIN_PASSWORD']) {
  delete process.env[key];
}

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../src/server');
const { closeDb, getDb, addStarterTemplates, initDb } = require('../src/db');
const { recordReplyMatch } = require('../src/services/replyTracker');
const gmailProvider = require('../src/services/gmailProvider');
const { createTestSchema } = require('./testDb');

const PASSWORD = 'Passw0rd123';

// Runs the app with an administrator and gives the test a way to act as anyone.
async function withApp(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailpulse-roles-'));
  process.env.ATTACHMENTS_DIR = path.join(tmpDir, 'attachments');
  const testDb = await createTestSchema();
  const app = await createApp(testDb.options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const call = async (cookie, method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    const data = res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
    return { status: res.status, data, cookie: res.headers.get('set-cookie')?.split(';')[0], headers: res.headers };
  };
  const person = (cookie) => ({
    get: (url) => call(cookie, 'GET', url),
    post: (url, body = {}) => call(cookie, 'POST', url, body),
    put: (url, body = {}) => call(cookie, 'PUT', url, body),
    del: (url) => call(cookie, 'DELETE', url)
  });
  const login = async (email, password = PASSWORD) => call(null, 'POST', '/api/session/login', { email, password });

  try {
    const setup = await call(null, 'POST', '/api/session/setup', { name: 'Boss', email: 'boss@example.com', password: PASSWORD });
    const admin = person(setup.cookie);
    const addUser = async (name, fields = {}) => {
      const email = `${name.toLowerCase()}@example.com`;
      const made = await admin.post('/api/users', { name, email, password: PASSWORD, ...fields });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      return { id: made.data.id, email, ...person((await login(email)).cookie) };
    };
    const addAccount = async (label) =>
      (await admin.post('/api/accounts', { provider_type: 'demo', label, email: `${label}@company.com` })).data.id;
    await fn({ admin, addUser, addAccount, login, testDb });
  } finally {
    app.stopBackgroundTasks();
    await new Promise((resolve) => server.close(resolve));
    await closeDb();
    await testDb.drop();
    delete process.env.ATTACHMENTS_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const mail = (to, extra = {}) => ({
  name: `Mail to ${to}`,
  subject_override: 'Hello',
  body_html_override: '<p>Hello</p>',
  recipients: [{ email: to }],
  delay_ms: 0,
  ...extra
});

async function finished(user, id) {
  for (let i = 0; i < 100; i++) {
    const { data } = await user.get(`/api/campaigns/${id}`);
    if (['completed', 'paused', 'failed'].includes(data.campaign.status)) return data;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('The campaign did not finish.');
}

test('each role reaches only its own part of the API', async () => {
  await withApp(async ({ admin, addUser }) => {
    const user = await addUser('Uma');
    for (const url of ['/api/users', '/api/reports/overview', '/api/reports/users', '/api/reports/emails', '/api/reports/emails/1', '/api/reports/emails/1/attachments/0', '/api/reports/users/1', '/api/reports/users/export', '/api/reports/emails/export', '/api/settings', '/api/auth/google', '/api/accounts/1/auth/google']) {
      assert.equal((await user.get(url)).status, 403, `user GET ${url}`);
    }
    assert.equal((await user.post('/api/users', { email: 'x@example.com', password: PASSWORD, role: 'admin' })).status, 403);
    assert.equal((await user.put(`/api/users/${user.id}`, { role: 'admin' })).status, 403);
    assert.equal((await user.post('/api/accounts', { provider_type: 'demo' })).status, 403);
    assert.equal((await user.put('/api/accounts/1', { label: 'x' })).status, 403);
    assert.equal((await user.del('/api/accounts/1')).status, 403);
    assert.equal((await user.put('/api/settings', { public_base_url: 'x.com' })).status, 403);

    for (const url of ['/api/dashboard', '/api/templates', '/api/contacts', '/api/campaigns', '/api/replies', '/api/opens/recent']) {
      assert.equal((await admin.get(url)).status, 403, `admin GET ${url}`);
      assert.equal((await user.get(url)).status, 200, `user GET ${url}`);
    }
    assert.equal((await admin.post('/api/campaigns', mail('a@x.com'))).status, 403);

    // Changing your own profile cannot change what you may do
    await user.put('/api/profile', { name: 'Uma S', role: 'admin', can_send_bulk: true });
    const { data } = await user.get('/api/profile');
    assert.deepEqual([data.user.name, data.user.role, data.user.can_send_bulk], ['Uma S', 'user', false]);
  });
});

test('users never see or change each other’s work', async () => {
  await withApp(async ({ addUser, addAccount }) => {
    const box = await addAccount('sales');
    const asha = await addUser('Asha', { account_ids: [box] });
    const ravi = await addUser('Ravi', { account_ids: [box] });

    assert.equal((await asha.get('/api/templates')).data.length, 3);
    assert.equal((await ravi.get('/api/templates')).data.length, 3);
    const template = (await asha.post('/api/templates', { name: 'Private', subject: 'S', body_html: '<p>x</p>' })).data;
    await asha.post('/api/contacts', { email: 'same@x.com', name: 'From Asha' });
    await ravi.post('/api/contacts', { email: 'same@x.com', name: 'From Ravi' });
    const [contact] = (await asha.get('/api/contacts')).data;
    assert.equal(contact.name, 'From Asha');
    assert.equal((await ravi.get('/api/contacts')).data[0].name, 'From Ravi');

    const campaign = (await asha.post('/api/campaigns', mail('lead@x.com'))).data;
    const { recipients } = await finished(asha, campaign.id);
    assert.equal((await asha.post(`/api/recipients/${recipients[0].id}/simulate-reply`)).status, 200);
    const [reply] = (await asha.get('/api/replies')).data;

    for (const [method, url] of [
      ['put', `/api/templates/${template.id}`],
      ['del', `/api/templates/${template.id}`],
      ['post', `/api/templates/${template.id}/duplicate`],
      ['put', `/api/contacts/${contact.id}`],
      ['del', `/api/contacts/${contact.id}`],
      ['get', `/api/campaigns/${campaign.id}`],
      ['get', `/api/campaigns/${campaign.id}/export`],
      ['post', `/api/campaigns/${campaign.id}/start`],
      ['post', `/api/campaigns/${campaign.id}/pause`],
      ['post', `/api/campaigns/${campaign.id}/cancel`],
      ['del', `/api/campaigns/${campaign.id}`],
      ['get', `/api/recipients/${recipients[0].id}/thread`],
      ['post', `/api/recipients/${recipients[0].id}/simulate-reply`],
      ['post', `/api/replies/${reply.id}/read`]
    ]) {
      assert.equal((await ravi[method](url)).status, 404, `${method} ${url}`);
    }
    assert.equal((await ravi.post('/api/campaigns', { name: 'x', template_id: template.id, recipients: [{ email: 'a@x.com' }] })).status, 400);
    assert.deepEqual((await ravi.get('/api/campaigns')).data, []);
    assert.deepEqual((await ravi.get(`/api/replies?campaign_id=${campaign.id}`)).data, []);
    assert.deepEqual((await ravi.get('/api/opens/recent')).data, []);
    const { data: home } = await ravi.get('/api/dashboard');
    assert.deepEqual([home.kpis.totalSent, home.kpis.unreadReplies, home.campaigns.length, home.recentReplies.length], [0, 0, 0, 0]);
    assert.equal(home.timeline.reduce((n, d) => n + d.sent + d.replies, 0), 0);
    const { data: ashaHome } = await asha.get('/api/dashboard');
    assert.equal(ashaHome.timeline.at(-1).sent, 1);
    assert.equal(ashaHome.kpis.unreadReplies, 1);
  });
});

test('the administrator decides which email accounts and how many people', async () => {
  await withApp(async ({ admin, addUser, addAccount }) => {
    const sales = await addAccount('sales');
    const secret = await addAccount('ceo');
    const user = await addUser('Asha');

    // No account yet
    assert.equal((await user.post('/api/campaigns', mail('a@x.com'))).status, 403);
    assert.deepEqual((await user.get('/api/profile')).data.accounts, []);

    await admin.put(`/api/users/${user.id}`, { account_ids: [sales] });
    const { data: accounts } = await user.get('/api/accounts');
    assert.deepEqual(accounts.map((a) => a.id), [sales]);
    assert.deepEqual(Object.keys(accounts[0]).sort(), ['email', 'id', 'label', 'provider_type', 'sender_name']);
    assert.equal((await user.post('/api/campaigns', mail('a@x.com', { sender_account_id: secret }))).status, 403);
    const sent = await user.post('/api/campaigns', mail('a@x.com'));
    assert.equal(sent.data.sender_account_id, sales);
    assert.equal((await finished(user, sent.data.id)).campaign.sent_count, 1);

    // Several people at once needs its own permission
    const many = mail('a@x.com', { recipients: Array.from({ length: 20 }, (_, i) => ({ email: `p${i}@x.com` })) });
    assert.equal((await user.post('/api/campaigns', many)).status, 403);
    await admin.put(`/api/users/${user.id}`, { can_send_bulk: true });
    assert.deepEqual((await user.get('/api/accounts')).data.map((a) => a.id), [sales], 'other permissions stay as they were');

    // Taking the account away stops a running campaign before the next email
    const running = (await user.post('/api/campaigns', { ...many, delay_ms: 60 })).data;
    await new Promise((r) => setTimeout(r, 150));
    await admin.put(`/api/users/${user.id}`, { account_ids: [] });
    const stopped = await finished(user, running.id);
    assert.equal(stopped.campaign.status, 'paused');
    assert.ok(stopped.recipients.some((r) => r.status === 'queued'));
    const again = await user.post(`/api/campaigns/${running.id}/start`);
    assert.equal(again.status, 400);
    assert.match(again.data.error, /administrator/);

    // A deleted account never falls back to another one
    await admin.put(`/api/users/${user.id}`, { account_ids: [sales] });
    const draft = (await user.post('/api/campaigns', mail('b@x.com', { start_immediately: false }))).data;
    await admin.del(`/api/accounts/${sales}`);
    assert.equal((await user.post(`/api/campaigns/${draft.id}/start`)).status, 400);

    assert.equal((await admin.put(`/api/users/${user.id}`, { account_ids: [99999] })).status, 400);
    assert.equal((await admin.put(`/api/users/${user.id}`, { role: 'owner' })).status, 400);
  });
});

test('turning a user off signs them out, and administrators cannot lock themselves out', async () => {
  await withApp(async ({ admin, addUser, login }) => {
    const user = await addUser('Asha');
    assert.equal((await admin.put(`/api/users/${user.id}`, { is_active: false })).status, 200);
    assert.equal((await user.get('/api/dashboard')).status, 401);
    assert.equal((await login(user.email)).status, 403);
    assert.equal((await login(user.email, 'Wrong12345')).status, 401);
    await admin.put(`/api/users/${user.id}`, { is_active: true, name: 'Asha P', email: 'asha.p@example.com' });
    assert.equal((await login('asha.p@example.com')).status, 200);

    // A new password from the administrator replaces the old one and signs the user out
    const session = await login('asha.p@example.com');
    assert.equal((await admin.put(`/api/users/${user.id}`, { password: 'weak' })).status, 400);
    await admin.put(`/api/users/${user.id}`, { password: 'NewPass456' });
    assert.equal((await login('asha.p@example.com')).status, 401);
    assert.equal((await login('asha.p@example.com', 'NewPass456')).status, 200);
    assert.ok(session.cookie);

    const me = (await admin.get('/api/users')).data.find((u) => u.role === 'admin');
    assert.equal((await admin.put(`/api/users/${me.id}`, { role: 'user' })).status, 400);
    assert.equal((await admin.put(`/api/users/${me.id}`, { is_active: false })).status, 400);
    assert.equal((await admin.del(`/api/users/${me.id}`)).status, 400);
    assert.equal((await admin.put(`/api/users/${me.id}`, { name: 'Big Boss' })).status, 200);
    assert.equal((await admin.put(`/api/users/${user.id}`, { email: 'boss@example.com' })).status, 400);
    assert.equal((await admin.post('/api/users', { name: 'No email', password: PASSWORD })).status, 400);
    assert.equal((await admin.put('/api/users/99999', { name: 'x' })).status, 404);
  });
});

test('reports count real emails per user, can be filtered, and export safely', async () => {
  await withApp(async ({ admin, addUser, addAccount }) => {
    const box = await addAccount('sales');
    const asha = await addUser('Asha', { account_ids: [box] });
    const ravi = await addUser('Ravi', { account_ids: [box] });
    const db = getDb();
    const make = (user, sentAt, recipients, extra = {}) =>
      db.campaign.create({
        data: {
          user_id: user.id, name: 'C', status: 'completed', provider_mode: 'smtp_pop3', sender_account_id: box, created_at: sentAt, ...extra,
          recipients: { create: recipients.map((r) => ({ status: 'sent', sent_at: sentAt, rendered_subject: 'Offer', ...r })) }
        },
        include: { recipients: true }
      });
    fs.mkdirSync(process.env.ATTACHMENTS_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.ATTACHMENTS_DIR, 'x-price.pdf'), 'PDF text');
    fs.writeFileSync(path.join(process.env.ATTACHMENTS_DIR, 'y-page.html'), '<script>1</script>');
    const old = '2026-01-10T09:00:00.000Z';
    const recent = '2026-02-10T09:00:00.000Z';
    const first = await make(asha, old, [{ email: 'a@x.com', open_count: 2 }, { email: 'b@x.com', rendered_html: '<p>Hello</p>' }], {
      bcc: 'hidden@x.com',
      attachments_json: JSON.stringify([{ originalName: 'price.pdf', filename: 'x-price.pdf', path: 'C:/secret', size: 10 },
        { originalName: 'page.html', filename: 'y-page.html' },
        { originalName: 'gone.txt', filename: 'z-gone.txt' },
        { originalName: 'sneaky', filename: '../../package.json' }
      ])
    });
    await make(asha, recent, [{ email: 'a@x.com', name: '=HYPERLINK("http://evil")' }, { email: 'bad@x.com', status: 'failed', sent_at: null }]);
    await make(ravi, recent, [{ email: 'c@y.com' }, { email: 'waiting@y.com', status: 'queued', sent_at: null }]);
    for (const id of ['<1@x>', '<2@x>']) {
      await recordReplyMatch(first.recipients[1], { messageId: id, fromEmail: 'b@x.com', subject: 'Re', text: 'Yes' });
    }
    const practice = (await ravi.post('/api/campaigns', mail('play@x.com'))).data;
    await finished(ravi, practice.id);

    const { data } = await admin.get('/api/reports/users');
    const row = (d, user) => d.users.find((u) => u.id === user.id);
    const a = row(data, asha);
    assert.deepEqual(
      [a.sent, a.people, a.failed, a.opened, a.replied, a.replies, a.reply_rate, a.accounts],
      [3, 2, 1, 2, 1, 2, 33.3, 'sales@company.com']
    );
    assert.equal(row(data, ravi).sent, 1);
    assert.equal(data.practiceHidden, 1);
    assert.ok(!data.users.some((u) => u.email === 'boss@example.com'));
    assert.equal(row((await admin.get('/api/reports/users?practice=1')).data, ravi).sent, 2);

    const february = `from=${encodeURIComponent('2026-02-01T00:00:00+05:30')}&to=2026-03-01`;
    assert.equal(row((await admin.get(`/api/reports/users?${february}`)).data, asha).sent, 1);
    assert.equal((await admin.get('/api/reports/users?from=nonsense')).status, 400);

    const emails = (await admin.get(`/api/reports/emails?user_id=${asha.id}`)).data;
    assert.equal(emails.total, 4);
    assert.equal(emails.emails[0].from_email, 'sales@company.com');
    assert.deepEqual(emails.counts, { all: 4, replied: 1, waiting: 2, failed: 1 });
    const replied = (await admin.get(`/api/reports/emails?user_id=${asha.id}&result=replied`)).data;
    assert.deepEqual([replied.total, replied.counts.all, replied.emails.length], [1, 4, 1]);
    assert.deepEqual([replied.emails[0].preview, replied.emails[0].replies.map((r) => r.preview)], ['Hello', ['Yes', 'Yes']]);
    assert.equal(replied.emails[0].files[0], 'price.pdf');
    assert.equal((await admin.get(`/api/reports/emails?user_id=${asha.id}&result=toString`)).data.total, 4);
    assert.equal((await admin.get('/api/reports/emails?search=HIDDEN')).data.total, 2, 'Bcc can be searched');
    assert.equal((await admin.get('/api/reports/emails?search=%25')).data.total, 0);

    // What a user did: their campaigns, single emails and replies, with the real content
    assert.deepEqual([a.campaigns, a.singles], [2, 0]);
    const campaigns = (await admin.get(`/api/reports/campaigns?user_id=${asha.id}`)).data;
    assert.deepEqual(campaigns.campaigns.map((c) => [c.sent, c.failed, c.opened, c.replied, c.replies]), [[1, 1, 0, 0, 0], [2, 0, 2, 1, 2]]);
    assert.equal(campaigns.total, 2);
    assert.equal(campaigns.campaigns[1].files[0], 'price.pdf');
    assert.doesNotMatch(JSON.stringify(campaigns), /secret|password|token/);
    const found = (await admin.get('/api/reports/campaigns?search=b@x.com')).data;
    assert.deepEqual(found.campaigns.map((c) => [c.id, c.sent]), [[first.id, 2]], 'a search keeps the whole campaign’s numbers');
    const inside = (await admin.get(`/api/reports/emails?campaign_id=${first.id}`)).data;
    assert.deepEqual(inside.emails.map((e) => e.to_email), ['b@x.com', 'a@x.com'], 'people who replied come first');
    const answers = (await admin.get(`/api/reports/replies?user_id=${asha.id}`)).data;
    assert.deepEqual([answers.total, answers.replies[0].message, answers.replies[0].email_id, answers.replies[0].sent_subject], [2, 'Yes', first.recipients[1].id, 'Offer']);
    assert.equal((await admin.get(`/api/reports/replies?user_id=${ravi.id}`)).data.total, 0);
    assert.equal((await admin.get('/api/reports/replies?search=%25')).data.total, 0);
    const singles = (await admin.get(`/api/reports/emails?user_id=${ravi.id}&kind=single&practice=1`)).data;
    assert.deepEqual(singles.emails.map((e) => e.to_email), ['play@x.com']);
    assert.equal((await admin.get(`/api/reports/campaigns?user_id=${ravi.id}&practice=1`)).data.total, 1);
    for (const url of ['campaigns', 'replies']) assert.equal((await asha.get(`/api/reports/${url}`)).status, 403);

    // One email in full, with its replies
    const full = (await admin.get(`/api/reports/emails/${first.recipients[1].id}`)).data;
    assert.deepEqual(
      [full.user_name, full.from_email, full.to_email, full.bcc, full.subject, full.body_html, full.reply_count],
      ['Asha', 'sales@company.com', 'b@x.com', 'hidden@x.com', 'Offer', '<p>Hello</p>', 2]
    );
    assert.deepEqual(full.replies.map((r) => r.body_text), ['Yes', 'Yes']);
    assert.deepEqual(full.attachments, [
      { name: 'price.pdf', size: 10, available: true },
      { name: 'page.html', size: 0, available: true },
      { name: 'gone.txt', size: 0, available: false },
      { name: 'sneaky', size: 0, available: false }
    ]);
    const attached = (i) => admin.get(`/api/reports/emails/${first.recipients[1].id}/attachments/${i}`);
    const pdf = await attached(0);
    assert.equal(pdf.data, 'PDF text');
    assert.match(pdf.headers.get('content-disposition'), /^inline; filename="price\.pdf"/);
    assert.match((await attached(1)).headers.get('content-disposition'), /^attachment;/, 'web pages are downloaded, not opened');
    for (const i of [2, 3, 4, -1, 'x']) assert.equal((await attached(i)).status, 404);

    // Everything about one user
    const about = (await admin.get(`/api/reports/users/${asha.id}`)).data;
    assert.deepEqual([about.name, about.accounts, about.numbers.sent, about.numbers.replies], ['Asha', ['sales@company.com'], 3, 2]);
    assert.deepEqual(about.people.map((p) => [p.email, p.sent, p.failed, p.opens, p.replies]), [
      ['b@x.com', 1, 0, 0, 2],
      ['a@x.com', 2, 0, 2, 0],
      ['bad@x.com', 0, 1, 0, 0]
    ]);
    assert.doesNotMatch(JSON.stringify(about), /password|token|config/);
    assert.equal((await admin.get(`/api/reports/users/${asha.id}?${february}`)).data.numbers.sent, 1);
    assert.equal((await admin.get('/api/reports/users/999999')).status, 404);
    assert.doesNotMatch(JSON.stringify(full), /password|token|config/);
    assert.equal(await db.reply.count({ where: { is_read: 1 } }), 0, 'looking does not mark replies as read for the user');
    const waiting = await db.recipient.findFirst({ where: { email: 'waiting@y.com' } });
    for (const id of [waiting.id, 'abc', 999999]) assert.equal((await admin.get(`/api/reports/emails/${id}`)).status, 404);

    const file = await admin.get('/api/reports/emails/export');
    assert.match(file.headers.get('content-disposition'), /attachment; filename="email-report-/);
    assert.match(file.data, /"'=HYPERLINK/);
    assert.match(file.data, /hidden@x\.com/);
    assert.doesNotMatch(file.data, /waiting@y\.com|play@x\.com/);
    assert.match((await admin.get('/api/reports/users/export')).data, /"Asha","asha@example\.com","Yes"/);

    const names = (await admin.get('/api/reports/users/export?columns=replies,user')).data;
    assert.match(names, /^\uFEFF?"User","Replies received"\r\n/);
    assert.match(names, /"Asha","2"/);
    const addresses = (await admin.get(`/api/reports/emails/export?user_id=${ravi.id}&columns=to`)).data;
    assert.match(addresses, /^\uFEFF?"Sent to"\r\n"c@y\.com"$/);

    const { data: overview } = await admin.get('/api/reports/overview');
    assert.deepEqual([overview.kpis.sent, overview.kpis.totalUsers, overview.kpis.replies], [4, 2, 2]);

    // A user can tidy up their own list, but not the report
    assert.equal((await asha.del(`/api/campaigns/${first.id}`)).status, 200);
    assert.equal((await asha.get(`/api/campaigns/${first.id}`)).status, 404);
    assert.equal((await asha.get('/api/replies')).data.length, 0);
    assert.equal(row((await admin.get('/api/reports/users')).data, asha).sent, 3);
    // Made-up replies only work on practice emails
    const real = await make(asha, recent, [{ email: 'z@x.com' }]);
    assert.equal((await asha.post(`/api/recipients/${real.recipients[0].id}/simulate-reply`)).status, 400);

    // Removing the user removes their part
    assert.equal((await admin.del(`/api/users/${asha.id}`)).status, 200);
    assert.ok(!row((await admin.get('/api/reports/users')).data, asha));
  });
});

test('only uploaded files can be attached', async () => {
  await withApp(async () => {
    const secret = path.join(__dirname, '..', 'package.json');
    const build = (attachments) =>
      Buffer.from(
        gmailProvider.buildRawMimeMessage({ from: 'a@x.com', to: 'b@x.com', subject: 'S', html: 'x', text: 'x', attachments }),
        'base64url'
      ).toString();
    assert.doesNotMatch(build([{ path: secret, filename: 'package.json' }]), /package\.json/);
    assert.doesNotMatch(build([{ filename: '../../package.json' }]), /package\.json/);
  });
});

test('data from before there were roles goes to the first administrator', async () => {
  await withApp(async ({ testDb }) => {
    const db = getDb();
    const now = new Date().toISOString();
    await db.contact.create({ data: { email: 'old@x.com', created_at: now } });
    await db.user.create({ data: { email: 'member@example.com', password_hash: 'x', role: 'member', created_at: now } });
    await initDb(testDb.options);
    const admin = await getDb().user.findFirst({ where: { role: 'admin' } });
    assert.equal((await getDb().contact.findFirst()).user_id, admin.id);
    const member = await getDb().user.findUnique({ where: { email: 'member@example.com' } });
    assert.equal(member.role, 'user');
    await addStarterTemplates(member.id);
    await addStarterTemplates(member.id);
    assert.equal(await getDb().template.count({ where: { user_id: member.id } }), 3);
  });
});
