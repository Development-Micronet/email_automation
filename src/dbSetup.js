// Gets PostgreSQL ready from the settings in .env: creates the database if it is missing and,
// the first time, copies the data from the old SQLite file.
const fs = require('node:fs');
const path = require('node:path');
const { Client, escapeIdentifier } = require('pg');
const { getDbConfig, getWanted } = require('./dbConfig');
const { createPrisma } = require('./prisma');
const { migrate } = require('./migrate');
const { importSqlite, hasData } = require('./importSqlite');

const OLD_FILE = path.join(__dirname, '..', 'data', 'automation.db');

const LABELS = {
  templates: 'templates',
  contacts: 'contacts',
  campaigns: 'campaigns',
  campaign_recipients: 'campaign recipients',
  replies: 'replies',
  email_opens: 'recorded opens',
  sender_accounts: 'sender accounts',
  users: 'sign-in users'
};

async function openClient(config) {
  const client = new Client({ ...config, connectionTimeoutMillis: 10000 });
  // Without a listener, a connection dropped halfway would crash the script with an unreadable error.
  client.on('error', () => {});
  try {
    await client.connect();
    return client;
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
}

async function createMissingDatabases(client, names, owner) {
  for (const name of names) {
    if ((await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount) continue;
    const db = escapeIdentifier(name);
    await client.query(`CREATE DATABASE ${db} OWNER ${escapeIdentifier(owner)} ENCODING 'UTF8' TEMPLATE template0`);
    await client.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
  }
}

// Tries the user and password already in .env. Returns false when PostgreSQL does not accept them.
async function connectWithEnv(wanted) {
  const { host, port, user, password, database, testDatabase } = wanted;
  const login = { host, port, user, password };
  let client;
  try {
    client = await openClient({ ...login, database });
  } catch (err) {
    if (err.code === '28P01' || err.code === '28000') return false;
    if (err.code !== '3D000') throw err;
    client = await openClient({ ...login, database: 'postgres' });
  }
  try {
    await createMissingDatabases(client, [database, testDatabase], user);
  } catch (err) {
    if (err.code === '42501') return false; // this user may not create databases, so the administrator has to
    throw err;
  } finally {
    await client.end();
  }
  return true;
}

async function appIsRunning(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function copyOldData(connection, oldFile = OLD_FILE) {
  await migrate(connection);
  const db = createPrisma({ connection });
  try {
    if (await hasData(db)) return;
    if (!fs.existsSync(oldFile)) {
      console.log('No older data found, starting fresh.');
      return;
    }
    console.log('Copying your existing data into PostgreSQL...');
    const counts = await importSqlite(db, oldFile);
    for (const [table, label] of Object.entries(LABELS)) console.log(`  ${counts[table] || 0} ${label}`);
    console.log(`Your old file is unchanged and stays as a backup: ${oldFile}`);
  } finally {
    await db.$disconnect();
  }
}

async function isReady(connection) {
  const db = createPrisma({ connection });
  try {
    return await hasData(db);
  } catch (err) {
    if (err.code === 'P2021' || err.code === 'P1003') return false; // no tables, or no database yet
    throw err;
  } finally {
    await db.$disconnect();
  }
}

// Runs at every start; does nothing once the database is ready.
async function setupFromEnv({ onlyIfNew = false } = {}) {
  const connection = getDbConfig();
  if (!connection) return; // initDb explains what to fill in
  if (onlyIfNew && (await isReady(connection))) return;
  // A copy that is still running could save something after its data has been copied.
  if (await appIsRunning(process.env.PORT || 3000)) {
    throw new Error('MailPulse is already running. Stop it first (Ctrl+C in its window), then start it again.');
  }
  if (!connection.connectionString && !(await connectWithEnv(getWanted(process.env)))) {
    throw new Error(
      'PostgreSQL did not accept DB_USER and DB_PASSWORD in .env, or that user may not create databases. ' +
        'Correct them there, or run  npm run db:setup  to have the user created for you.'
    );
  }
  await copyOldData(connection, process.env.DB_PATH || OLD_FILE);
}

module.exports = { openClient, createMissingDatabases, connectWithEnv, appIsRunning, copyOldData, setupFromEnv };
