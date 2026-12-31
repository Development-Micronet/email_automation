// The administrator's dashboard and reports. Mounted behind requireAdmin.
const { getDb, getAllSettings } = require('../db');
const { asyncRouter } = require('../asyncRouter');
const reports = require('../services/reports');
const tracking = require('../services/tracking');
const { sendExport } = require('../services/csvExport');
const { sendAttachment } = require('../services/attachments');

const rate = (part, whole) => (whole > 0 ? Number(((part / whole) * 100).toFixed(1)) : 0);

const today = () => new Date().toISOString().slice(0, 10);

const pageOf = (query) => Math.min(Math.max(1, Math.trunc(Number(query.page)) || 1), 1000000);

const withRates = (users) =>
  users.map((u) => ({ ...u, is_active: Boolean(u.is_active), open_rate: rate(u.opened, u.sent), reply_rate: rate(u.replied, u.sent) }));

function createReportsRouter() {
  const router = asyncRouter();

  router.get('/overview', async (req, res) => {
    const db = getDb();
    const everything = reports.readFilters();
    const [users, recent, timeline, practiceHidden, totalUsers, activeUsers, accounts, settings] = await Promise.all([
      reports.userReport(everything),
      reports.emailReport(everything, { limit: 10 }),
      reports.activityOfEveryone(),
      reports.countHiddenPractice(everything),
      db.user.count({ where: { role: 'user' } }),
      db.user.count({ where: { role: 'user', is_active: 1 } }),
      db.senderAccount.count({ where: { provider_type: { not: 'demo' } } }),
      getAllSettings(db)
    ]);
    const total = (key) => users.reduce((sum, u) => sum + u[key], 0);
    const sent = total('sent');
    res.json({
      kpis: {
        totalUsers,
        activeUsers,
        accounts,
        sent,
        failed: total('failed'),
        opened: total('opened'),
        replied: total('replied'),
        replies: total('replies'),
        openRate: rate(total('opened'), sent),
        replyRate: rate(total('replied'), sent)
      },
      users: withRates(users),
      recent,
      timeline,
      practiceHidden,
      openTracking: tracking.trackingStatus(settings).enabled
    });
  });

  router.get('/users', async (req, res) => {
    const filters = reports.readFilters(req.query);
    const [users, practiceHidden] = await Promise.all([reports.userReport(filters), reports.countHiddenPractice(filters)]);
    res.json({ users: withRates(users), practiceHidden });
  });

  router.get('/users/export', (req, res) =>
    sendExport(req, res, 'users', `user-report-${today()}`, async () => withRates(await reports.userReport(reports.readFilters(req.query)))));

  router.get('/emails', async (req, res) => {
    const filters = reports.readFilters(req.query);
    const page = pageOf(req.query);
    const [emails, counts] = await Promise.all([
      reports.emailActivity(filters, page),
      reports.countResults(filters)
    ]);
    res.json({ emails, counts, total: counts[filters.result || 'all'], page, pageSize: reports.PAGE_SIZE });
  });

  router.get('/campaigns', async (req, res) => {
    const page = pageOf(req.query);
    res.json({ ...(await reports.campaignReport(reports.readFilters(req.query), page)), page, pageSize: reports.LIST_SIZE });
  });

  router.get('/replies', async (req, res) => {
    const page = pageOf(req.query);
    res.json({ ...(await reports.replyReport(reports.readFilters(req.query), page)), page, pageSize: reports.LIST_SIZE });
  });

  router.get('/emails/export', (req, res) =>
    sendExport(req, res, 'emails', `email-report-${today()}`, () => reports.emailReport(reports.readFilters(req.query))));

  router.get('/users/:id', async (req, res) => {
    const user = await reports.userDetails(req.params.id, reports.readFilters(req.query));
    if (!user) return res.status(404).json({ error: 'This user is no longer here.' });
    res.json(user);
  });

  router.get('/emails/:id/attachments/:index', async (req, res) => {
    const file = await reports.emailAttachment(req.params.id, req.params.index);
    if (!file) return res.status(404).json({ error: 'This file is no longer on the server.' });
    sendAttachment(res, file.fullPath, file.name);
  });

  router.get('/emails/:id', async (req, res) => {
    const email = await reports.emailDetails(req.params.id);
    if (!email) return res.status(404).json({ error: 'This email is no longer here.' });
    res.json(email);
  });

  return router;
}

module.exports = { createReportsRouter };
