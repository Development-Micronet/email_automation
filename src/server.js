if (process.env.NODE_ENV !== 'test') {
  require('dotenv').config();
}
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { initDb, getAllSettings, getSenderAccounts } = require('./db');
const { setupFromEnv } = require('./dbSetup');
const { describeDbError, isConnectionError } = require('./prisma');
const { createApiRouter } = require('./routes/api');
const { createReportsRouter } = require('./routes/reports');
const replyTracker = require('./services/replyTracker');
const tracking = require('./services/tracking');
const auth = require('./auth');

// dbOptions: { connection, schema }. Uses the database in .env when left out.
async function createApp(dbOptions) {
  await initDb(dbOptions);
  await auth.seedAdminFromEnv();
  const app = express();

  if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(auth.securityHeaders);

  // Public open-tracking pixel (no login: it is requested by the recipient's mail app).
  app.get('/t/o/:token.gif', async (req, res) => {
    try {
      await tracking.recordOpen(req.params.token, req.get('user-agent') || '');
    } catch (err) {
      console.error('Open tracking failed:', err.message);
    }
    res.set({
      'Content-Type': 'image/gif',
      'Content-Length': tracking.PIXEL_GIF.length,
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      Pragma: 'no-cache'
    });
    res.end(tracking.PIXEL_GIF);
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  app.use(express.json({ limit: '45mb' }));
  app.use('/api/uploads', express.raw({ type: 'application/octet-stream', limit: '26mb' }));
  app.use(express.urlencoded({ extended: true }));

  let syncTimer = null;
  let stopped = false;

  async function scheduleReplySync() {
    const settings = await getAllSettings();
    const accounts = await getSenderAccounts();
    if (stopped) return;
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = null;
    const hasLiveAccount = accounts.some((a) => a.provider_type !== 'demo') || settings.provider_mode !== 'demo';
    const mins = Number(settings.auto_sync_minutes || 0);
    if (mins > 0 && hasLiveAccount) {
      syncTimer = setInterval(() => {
        replyTracker.syncReplies().catch((err) => {
          console.error('Background reply sync failed:', err.message);
        });
      }, mins * 60 * 1000);
      if (syncTimer.unref) syncTimer.unref();
    }
  }

  app.use('/api', auth.sameOriginGuard);
  app.use('/api/session', auth.createAuthRouter());
  app.use('/api', auth.requireAuth);
  app.use('/api/users', auth.createUsersRouter());
  app.use('/api/reports', auth.requireAdmin, createReportsRouter());
  app.use('/api', createApiRouter({ onSettingsUpdated: scheduleReplySync }));
  app.use('/api', (err, req, res, next) => {
    if (!err) return next();
    if (res.headersSent) return next(err);
    const dbError = describeDbError(err);
    if (dbError) {
      if (dbError.status >= 500) console.error(`Database error on ${req.method} ${req.path}:`, err.message);
      return res.status(dbError.status).json({ error: dbError.message });
    }
    const status = err.status || err.statusCode || 400;
    const message =
      err.type === 'entity.too.large'
        ? 'Uploaded file exceeds the 25 MB limit.'
        : err.message || 'Invalid API request.';
    res.status(status).json({ error: message });
  });
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  await scheduleReplySync();
  app.stopBackgroundTasks = () => {
    stopped = true;
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = null;
  };

  return app;
}

function resolveHost(argv = process.argv.slice(2)) {
  const idx = argv.findIndex((a) => a === '--host' || a.startsWith('--host='));
  if (idx !== -1) {
    const arg = argv[idx];
    if (arg.startsWith('--host=')) {
      return arg.slice('--host='.length).trim() || '0.0.0.0';
    }
    const next = argv[idx + 1];
    if (next && !next.startsWith('-')) {
      return next.trim();
    }
    return '0.0.0.0';
  }
  return (process.env.HOST || '127.0.0.1').trim();
}

function getNetworkUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return urls;
}

function explainStartupError(err) {
  if (['28P01', '28000', 'P1000', 'P1010'].includes(err.code)) {
    return 'PostgreSQL did not accept the database user or password in .env. Check DB_USER and DB_PASSWORD.';
  }
  if (err.code === '3D000' || err.code === 'P1003') return 'The database in .env (DB_NAME) does not exist yet. Run  npm run db:setup';
  if (isConnectionError(err)) {
    return `Could not reach PostgreSQL. Is it running, and are DB_HOST and DB_PORT in .env correct? (${err.message || err.code})`;
  }
  return err.message;
}

async function main() {
  const PORT = Number(process.env.PORT || 3000);
  const HOST = resolveHost();
  await setupFromEnv();
  const app = await createApp();
  const server = app.listen(PORT, HOST, () => {
    console.log(`MailPulse running locally:  http://localhost:${PORT}`);
    if (HOST === '0.0.0.0' || HOST === '::') {
      const netUrls = getNetworkUrls(PORT);
      for (const u of netUrls) {
        console.log(`MailPulse network access: ${u}`);
      }
    } else if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
      console.log(`MailPulse network access: http://${HOST}:${PORT}`);
    }
  });
  server.on('error', (err) => {
    console.error(
      err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Is MailPulse already running?` : err.message
    );
    process.exit(1);
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`MailPulse could not start: ${explainStartupError(err)}`);
    process.exit(1);
  });
}

module.exports = { createApp };
