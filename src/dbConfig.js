// Where the database is, from .env: DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD.
// DATABASE_URL (one long address, as hosted databases give you) is used instead when it is filled in.
const DEFAULTS = { host: 'localhost', port: 5432, database: 'mailpulse', user: 'postgres' };

function fromParts(env, database) {
  return {
    host: env.DB_HOST || DEFAULTS.host,
    port: Number(env.DB_PORT || DEFAULTS.port),
    database,
    user: env.DB_USER || DEFAULTS.user,
    password: env.DB_PASSWORD || ''
  };
}

// Returns null when no password (or address) has been filled in yet.
function getDbConfig(env = process.env) {
  if (env.DATABASE_URL) return { connectionString: env.DATABASE_URL };
  return env.DB_PASSWORD ? fromParts(env, env.DB_NAME || DEFAULTS.database) : null;
}

function getTestDbConfig(env = process.env) {
  if (env.TEST_DATABASE_URL) return { connectionString: env.TEST_DATABASE_URL };
  return env.DB_PASSWORD ? fromParts(env, testDbName(env)) : null;
}

// The same settings as one address, which is what Prisma's command line needs. Empty when not filled in.
function getDbUrl(config = getDbConfig()) {
  if (!config) return '';
  if (config.connectionString) return config.connectionString;
  const e = encodeURIComponent;
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  return `postgresql://${e(config.user)}:${e(config.password)}@${host}:${config.port}/${e(config.database)}`;
}

function testDbName(env) {
  return env.TEST_DB_NAME || `${env.DB_NAME || DEFAULTS.database}_test`;
}

function getWanted(env) {
  return { ...fromParts(env, env.DB_NAME || DEFAULTS.database), testDatabase: testDbName(env) };
}

module.exports = { getDbConfig, getTestDbConfig, getDbUrl, getWanted };
