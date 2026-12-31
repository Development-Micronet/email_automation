// Creates or updates the tables from prisma/migrations, using Prisma's own command line.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { getDbUrl } = require('./dbConfig');
const { createPrisma } = require('./prisma');

const ROOT = path.join(__dirname, '..');

// The command line takes a few seconds, so it only runs when there is something new to apply.
async function isUpToDate(connection, schema) {
  const wanted = fs
    .readdirSync(path.join(ROOT, 'prisma', 'migrations'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const db = createPrisma({ connection, schema });
  try {
    const [{ found }] = await db.$queryRaw`SELECT to_regclass('_prisma_migrations') IS NOT NULL AS found`;
    if (!found) return false;
    const rows = await db.$queryRaw`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    const done = new Set(rows.map((r) => r.migration_name));
    return wanted.every((name) => done.has(name));
  } finally {
    await db.$disconnect();
  }
}

async function migrate(connection, schema) {
  if (await isUpToDate(connection, schema)) return;
  let url = getDbUrl(connection);
  if (schema) url += `${url.includes('?') ? '&' : '?'}schema=${encodeURIComponent(schema)}`;

  const output = [];
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
      cwd: ROOT,
      windowsHide: true,
      env: { ...process.env, PRISMA_TARGET_URL: url, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' }
    });
    child.stdout.on('data', (d) => output.push(d));
    child.stderr.on('data', (d) => output.push(d));
    child.on('error', reject);
    child.on('close', resolve);
  });
  if (code !== 0) throw new Error(`The database tables could not be created or updated.\n${Buffer.concat(output).toString().trim()}`);
}

module.exports = { migrate };
