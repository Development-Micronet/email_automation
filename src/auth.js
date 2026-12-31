const crypto = require('node:crypto');
const { getDb, transaction, adoptOwnerless, addStarterTemplates } = require('./db');
const { isUniqueError, toId } = require('./prisma');
const { asyncRouter, catchAsync } = require('./asyncRouter');

const COOKIE_NAME = 'mp_session';
const SESSION_DAYS = 7;
const REMEMBER_DAYS = 30;
const MIN_PASSWORD_LENGTH = 8;

// ---------- password hashing (scrypt, no extra dependencies) ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const actual = crypto.scryptSync(String(password), salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function validatePassword(password) {
  const pw = String(password || '');
  if (pw.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) {
    return 'Password must contain at least one letter and one number.';
  }
  return null;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''));
}

// ---------- cookies & sessions ----------
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[key] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

function isSecureRequest(req) {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return req.secure || String(req.get('x-forwarded-proto') || '').split(',')[0].trim() === 'https';
}

function setSessionCookie(req, res, token, days) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${days * 86400}`
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isSecureRequest(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function createSession(userId, days) {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  await db.session.create({
    data: {
      token_hash: sha256(token),
      user_id: userId,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + days * 86400000).toISOString()
    }
  });
  // opportunistic cleanup of expired sessions
  await db.session.deleteMany({ where: { expires_at: { lt: new Date(now).toISOString() } } });
  return token;
}

async function getUserFromRequest(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!token) return null;
  const db = getDb();
  const session = await db.session.findUnique({ where: { token_hash: sha256(token) }, include: { user: true } });
  if (!session) return null;
  if (new Date(session.expires_at).getTime() < Date.now()) {
    await db.session.deleteMany({ where: { token_hash: session.token_hash } });
    return null;
  }
  if (!session.user.is_active) return null;
  return { ...publicUser(session.user), tokenHash: session.token_hash };
}

function publicUser(u) {
  return u ? { id: u.id, email: u.email, name: u.name, role: u.role, can_send_bulk: Boolean(u.can_send_bulk) } : null;
}

function countUsers(db = getDb()) {
  return db.user.count();
}

const DUMMY_HASH = hashPassword('not-a-real-password-0');

// ---------- brute-force protection (in memory) ----------
const failedLogins = new Map();
const MAX_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;

function lockKey(req, email) {
  return `${req.ip || ''}|${String(email || '').toLowerCase()}`;
}

function checkLock(key) {
  const entry = failedLogins.get(key);
  if (!entry) return 0;
  if (entry.lockedUntil && entry.lockedUntil > Date.now()) return entry.lockedUntil - Date.now();
  if (entry.lockedUntil && entry.lockedUntil <= Date.now()) failedLogins.delete(key);
  return 0;
}

function registerFailure(key) {
  const entry = failedLogins.get(key) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= MAX_ATTEMPTS) {
    entry.lockedUntil = Date.now() + LOCK_MS;
    entry.count = 0;
  }
  failedLogins.set(key, entry);
}

// ---------- middleware ----------
const requireAuth = catchAsync(async (req, res, next) => {
  const user = await getUserFromRequest(req);
  if (!user) {
    return res.status(401).json({ error: 'Please sign in to continue.', code: 'AUTH_REQUIRED' });
  }
  req.user = user;
  next();
});

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only an administrator can do this.' });
  }
  next();
}

// Sending and reading mail is for users. Administrators see the results in the reports.
function requireUser(req, res, next) {
  if (!req.user || req.user.role !== 'user') {
    return res.status(403).json({ error: 'Administrators don’t send emails. Sign in as a user to do this.' });
  }
  next();
}

// Blocks cross-site form posts: if the browser sends an Origin it must match this host.
function sameOriginGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = '';
    }
    if (originHost !== req.get('host')) {
      return res.status(403).json({ error: 'Blocked a request from another website.' });
    }
  }
  next();
}

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
}

// ---------- routes ----------
function createAuthRouter() {
  const router = asyncRouter();

  router.get('/status', async (req, res) => {
    const user = await getUserFromRequest(req);
    res.json({ setupRequired: (await countUsers()) === 0, user: publicUser(user) });
  });

  // First-run: create the administrator account. Only works while there are no users.
  router.post('/setup', async (req, res) => {
    const alreadyDone = () =>
      res.status(403).json({ error: 'Setup has already been completed. Please sign in.' });
    if ((await countUsers()) > 0) return alreadyDone();
    const { name = '', email = '', password = '' } = req.body || {};
    const cleanEmail = String(email).trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    const pwError = validatePassword(password);
    if (pwError) return res.status(400).json({ error: pwError });

    const user = await transaction(async (tx) => {
      // Two people opening the setup page at once: only the first becomes the administrator.
      await tx.$executeRaw`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`;
      if ((await countUsers(tx)) > 0) return null;
      const now = new Date().toISOString();
      const created = await tx.user.create({
        data: {
          email: cleanEmail,
          name: String(name).trim() || cleanEmail.split('@')[0],
          password_hash: hashPassword(password),
          role: 'admin',
          created_at: now,
          last_login_at: now
        }
      });
      await adoptOwnerless(tx);
      return created;
    });
    if (!user) return alreadyDone();
    const token = await createSession(user.id, SESSION_DAYS);
    setSessionCookie(req, res, token, SESSION_DAYS);
    res.status(201).json({ user: publicUser(user) });
  });

  router.post('/login', async (req, res) => {
    const { email = '', password = '', remember = false } = req.body || {};
    const cleanEmail = String(email).trim().toLowerCase();
    const key = lockKey(req, cleanEmail);
    const lockedMs = checkLock(key);
    if (lockedMs > 0) {
      const mins = Math.ceil(lockedMs / 60000);
      return res.status(429).json({
        error: `Too many wrong attempts. Please wait ${mins} minute${mins === 1 ? '' : 's'} and try again.`
      });
    }

    const db = getDb();
    const user = await db.user.findUnique({ where: { email: cleanEmail } });
    // Always run a hash comparison so response time doesn't reveal whether the email exists.
    const ok = verifyPassword(password, user ? user.password_hash : DUMMY_HASH) && Boolean(user);
    if (!ok) {
      registerFailure(key);
      return res.status(401).json({ error: 'That email or password is not correct.' });
    }

    failedLogins.delete(key);
    if (!user.is_active) {
      return res.status(403).json({ error: 'Your account is turned off. Ask your administrator to turn it on again.' });
    }
    const days = remember ? REMEMBER_DAYS : SESSION_DAYS;
    const token = await createSession(user.id, days);
    await db.user.updateMany({ where: { id: user.id }, data: { last_login_at: new Date().toISOString() } });
    setSessionCookie(req, res, token, days);
    res.json({ user: publicUser(user) });
  });

  router.post('/logout', async (req, res) => {
    const user = await getUserFromRequest(req);
    if (user) await getDb().session.deleteMany({ where: { token_hash: user.tokenHash } });
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.post('/password', requireAuth, async (req, res) => {
    const { current_password = '', new_password = '' } = req.body || {};
    const db = getDb();
    const row = await db.user.findUnique({ where: { id: req.user.id } });
    if (!row || !verifyPassword(current_password, row.password_hash)) {
      return res.status(400).json({ error: 'Your current password is not correct.' });
    }
    const pwError = validatePassword(new_password);
    if (pwError) return res.status(400).json({ error: pwError });
    await db.user.update({ where: { id: req.user.id }, data: { password_hash: hashPassword(new_password) } });
    // sign out all other devices
    await db.session.deleteMany({ where: { user_id: req.user.id, token_hash: { not: req.user.tokenHash } } });
    res.json({ ok: true });
  });

  return router;
}

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

// Reads the fields the administrator filled in. Fields that were left out are not changed.
function readUserFields(body = {}) {
  const data = {};
  if (body.email !== undefined) {
    data.email = String(body.email).trim().toLowerCase();
    if (!isValidEmail(data.email)) throw badRequest('Please enter a valid email address.');
  }
  if (body.name !== undefined) data.name = String(body.name).trim();
  if (body.role !== undefined) {
    if (!['admin', 'user'].includes(body.role)) throw badRequest('Choose a role: admin or user.');
    data.role = body.role;
  }
  for (const key of ['is_active', 'can_send_bulk']) {
    if (body[key] !== undefined) data[key] = body[key] ? 1 : 0;
  }
  return data;
}

async function saveUserAccounts(userId, accountIds, tx) {
  if (accountIds === undefined) return;
  if (!Array.isArray(accountIds)) throw badRequest('Choose the email accounts from the list.');
  const ids = [...new Set(accountIds.map(toId))];
  if ((await tx.senderAccount.count({ where: { id: { in: ids } } })) !== ids.length) {
    throw badRequest('One of the chosen email accounts no longer exists.');
  }
  await tx.userSenderAccount.deleteMany({ where: { user_id: userId } });
  await tx.userSenderAccount.createMany({ data: ids.map((id) => ({ user_id: userId, sender_account_id: id })) });
}

function describeUserError(err) {
  if (isUniqueError(err)) return badRequest('Someone with this email already exists.');
  return err;
}

// Users and what each of them may do (admin only) — mounted behind requireAuth.
function createUsersRouter() {
  const router = asyncRouter();
  router.use(requireAdmin);

  router.get('/', async (req, res) => {
    const rows = await getDb().user.findMany({
      include: { sender_accounts: { select: { sender_account_id: true } } },
      orderBy: { id: 'asc' }
    });
    res.json(
      rows.map((u) => ({
        ...publicUser(u),
        is_active: Boolean(u.is_active),
        created_at: u.created_at,
        last_login_at: u.last_login_at,
        account_ids: u.sender_accounts.map((a) => a.sender_account_id)
      }))
    );
  });

  router.post('/', async (req, res) => {
    const { password = '', account_ids, ...body } = req.body || {};
    const data = readUserFields({ email: '', ...body });
    const pwError = validatePassword(password);
    if (pwError) throw badRequest(pwError);
    try {
      const user = await transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            ...data,
            name: data.name || data.email.split('@')[0],
            password_hash: hashPassword(password),
            created_at: new Date().toISOString()
          }
        });
        await saveUserAccounts(created.id, account_ids, tx);
        if (created.role === 'user') await addStarterTemplates(created.id, tx);
        return created;
      });
      res.status(201).json({ id: user.id });
    } catch (err) {
      throw describeUserError(err);
    }
  });

  router.put('/:id', async (req, res) => {
    const id = toId(req.params.id);
    const { password, account_ids, ...body } = req.body || {};
    const data = readUserFields(body);
    if (data.name === '') delete data.name;
    if (password) {
      const pwError = validatePassword(password);
      if (pwError) throw badRequest(pwError);
      data.password_hash = hashPassword(password);
    }
    if (id === req.user.id && (data.is_active === 0 || data.role === 'user')) {
      throw badRequest('You can’t turn off your own account or stop being an administrator.');
    }
    try {
      const found = await transaction(async (tx) => {
        if ((await tx.user.updateMany({ where: { id }, data })).count === 0) return false;
        await saveUserAccounts(id, account_ids, tx);
        if (data.role === 'user') await addStarterTemplates(id, tx);
        if (data.is_active === 0 || password) await tx.session.deleteMany({ where: { user_id: id } });
        return true;
      });
      if (!found) return res.status(404).json({ error: 'User not found.' });
      res.json({ ok: true });
    } catch (err) {
      throw describeUserError(err);
    }
  });

  router.post('/:id/reset-password', async (req, res) => {
    const pwError = validatePassword(req.body?.password);
    if (pwError) return res.status(400).json({ error: pwError });
    const db = getDb();
    const id = toId(req.params.id);
    const info = await db.user.updateMany({ where: { id }, data: { password_hash: hashPassword(req.body.password) } });
    if (info.count === 0) return res.status(404).json({ error: 'User not found.' });
    await db.session.deleteMany({ where: { user_id: id } });
    res.json({ ok: true });
  });

  // Also removes everything that belongs to the user, including their part of the reports.
  router.delete('/:id', async (req, res) => {
    const id = toId(req.params.id);
    if (id === req.user.id) return res.status(400).json({ error: 'You cannot remove your own account.' });
    const info = await getDb().user.deleteMany({ where: { id } });
    if (info.count === 0) return res.status(404).json({ error: 'User not found.' });
    res.json({ deleted: true });
  });

  return router;
}

// Creates a user, or (when reset=true) updates the password/role of an existing one. Used by the CLI and .env seeding.
async function upsertUser({ email, name = '', password, role = 'admin', reset = false }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!isValidEmail(cleanEmail)) throw new Error('Please provide a valid email address.');
  const pwError = validatePassword(password);
  if (pwError) throw new Error(pwError);
  const db = getDb();
  const existing = await db.user.findUnique({ where: { email: cleanEmail } });
  if (existing) {
    if (!reset) return { id: existing.id, created: false };
    await db.user.update({ where: { id: existing.id }, data: { password_hash: hashPassword(password), role } });
    await db.session.deleteMany({ where: { user_id: existing.id } });
    return { id: existing.id, created: false, reset: true };
  }
  const user = await db.user.create({
    data: {
      email: cleanEmail,
      name: String(name).trim() || cleanEmail.split('@')[0],
      password_hash: hashPassword(password),
      role,
      created_at: new Date().toISOString()
    }
  });
  return { id: user.id, created: true };
}

// If ADMIN_EMAIL and ADMIN_PASSWORD are set in .env, make sure that admin exists at startup.
async function seedAdminFromEnv() {
  const email = (process.env.ADMIN_EMAIL || '').trim();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email || !password) return null;
  try {
    const res = await upsertUser({
      email,
      name: process.env.ADMIN_NAME || '',
      password,
      role: 'admin',
      reset: String(process.env.ADMIN_RESET_PASSWORD || '').toLowerCase() === 'true'
    });
    await adoptOwnerless(getDb());
    if (res.created) console.log(`Admin account created from .env: ${email.toLowerCase()}`);
    else if (res.reset) console.log(`Admin password reset from .env: ${email.toLowerCase()}`);
    return res;
  } catch (err) {
    console.error('Could not create admin from .env:', err.message);
    return null;
  }
}

module.exports = {
  upsertUser,
  seedAdminFromEnv,
  hashPassword,
  verifyPassword,
  requireAuth,
  requireAdmin,
  requireUser,
  sameOriginGuard,
  securityHeaders,
  createAuthRouter,
  createUsersRouter,
  getUserFromRequest
};
