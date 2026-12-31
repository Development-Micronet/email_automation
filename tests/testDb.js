// Every test gets its own empty, temporary schema, removed afterwards. Real data is never touched:
// tests only use the separate database TEST_DB_NAME (normally mailpulse_test), made when MailPulse first starts.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const { createPrisma } = require('../src/prisma');
const { migrate } = require('../src/migrate');
const { getDbConfig, getTestDbConfig } = require('../src/dbConfig');

function getConnection() {
  const envFile = path.join(__dirname, '..', '.env');
  const env = { ...(fs.existsSync(envFile) ? dotenv.parse(fs.readFileSync(envFile)) : {}), ...process.env };
  const connection = getTestDbConfig(env);
  if (!connection) throw new Error('The test database is not set up. Fill in DB_PASSWORD in .env and start MailPulse once.');
  if (JSON.stringify(connection) === JSON.stringify(getDbConfig(env))) {
    throw new Error('TEST_DB_NAME must not be the same as DB_NAME.');
  }
  return connection;
}

async function createTestSchema() {
  const connection = getConnection();
  const schema = `test_${crypto.randomBytes(8).toString('hex')}`;
  const run = async (sql) => {
    const db = createPrisma({ connection });
    try {
      await db.$executeRawUnsafe(sql);
    } finally {
      await db.$disconnect();
    }
  };
  await run(`CREATE SCHEMA ${schema}`);
  await migrate(connection, schema);
  return { options: { connection, schema }, drop: () => run(`DROP SCHEMA ${schema} CASCADE`) };
}

module.exports = { createTestSchema };
