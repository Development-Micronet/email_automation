// npm run db:setup
// Creates the PostgreSQL user and databases, copies the old SQLite data across, and saves the connection in .env.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const dotenv = require('dotenv');
const { escapeIdentifier, escapeLiteral } = require('pg');
const { getDbConfig, getWanted } = require('../src/dbConfig');
const { openClient, createMissingDatabases, connectWithEnv, appIsRunning, copyOldData } = require('../src/dbSetup');

const ROOT = path.join(__dirname, '..');
const ENV_FILE = process.env.MAILPULSE_ENV_FILE || path.join(ROOT, '.env');

function createPrompter() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const waiting = [];
  const lines = [];
  let closed = false;
  let hidden = false;
  const write = rl._writeToOutput?.bind(rl);
  if (write) rl._writeToOutput = (text) => write(hidden ? text.replace(/[^\r\n]/g, '') : text);
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
  rl.on('SIGINT', () => {
    console.log('\nStopped. Nothing more was changed.');
    process.exit(1);
  });
  rl.on('close', () => {
    closed = true;
    while (waiting.length) waiting.shift()('');
  });
  const ask = async (question, fallback = '') => {
    process.stdout.write(fallback ? `${question} [${fallback}]: ` : `${question}: `);
    const answer = lines.length ? lines.shift() : closed ? '' : await new Promise((resolve) => waiting.push(resolve));
    return answer.trim() || fallback;
  };
  return {
    ask,
    askHidden: async (question) => {
      process.stdout.write(`${question}: `);
      hidden = true;
      const answer = lines.length ? lines.shift() : closed ? '' : await new Promise((resolve) => waiting.push(resolve));
      hidden = false;
      return answer;
    },
    close: () => rl.close()
  };
}

function readEnv() {
  return fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
}

// A password with # or spaces must be quoted, or .env cuts it short.
function quoteEnv(value) {
  const text = String(value);
  if (/^[\w.@:/+-]*$/.test(text)) return text;
  const quote = ["'", '"', '`'].find((q) => !text.includes(q));
  if (!quote) throw new Error('This password mixes every kind of quote mark, which .env cannot store.');
  return `${quote}${text}${quote}`;
}

// Changes only the named lines and leaves the rest of .env exactly as it is.
function saveEnv(values) {
  let text = readEnv();
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${quoteEnv(value)}`;
    const existing = new RegExp(`^${key}=[^\\r\\n]*`, 'm');
    if (existing.test(text)) {
      text = text.replace(existing, () => line);
    } else {
      if (text && !text.endsWith('\n')) text += eol;
      text += `${line}${eol}`;
    }
  }
  fs.writeFileSync(ENV_FILE, text);
}

// Creates the user and databases as the PostgreSQL administrator. Returns the password to save in .env.
async function createAsAdmin(prompter, wanted) {
  console.log('\nSign in to PostgreSQL as its administrator (the password you chose when installing it).');
  const { host, port, user: role, database, testDatabase } = wanted;
  const user = await prompter.ask('Administrator', 'postgres');

  let admin;
  let adminPassword;
  for (let attempt = 1; ; attempt++) {
    adminPassword = await prompter.askHidden('Password (typing stays hidden)');
    console.log('');
    try {
      admin = await openClient({ host, port, user, password: adminPassword, database: 'postgres' });
      break;
    } catch (err) {
      if (err.code !== '28P01' || attempt === 3) throw err;
      console.log('That password was not accepted. Please try again.');
    }
  }

  try {
    // .env names the administrator itself: use it as it is and never change its password.
    if (role === user) {
      await createMissingDatabases(admin, [database, testDatabase], role);
      return adminPassword;
    }

    const password = wanted.password || crypto.randomBytes(24).toString('hex');
    const roleName = escapeIdentifier(role);
    if ((await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) {
      const answer = await prompter.ask(
        `PostgreSQL already has a user called "${role}". Change its password for this app? (y/n)`,
        'y'
      );
      if (!/^y/i.test(answer)) throw new Error('Stopped. Nothing was changed.');
      await admin.query(`ALTER ROLE ${roleName} LOGIN PASSWORD ${escapeLiteral(password)}`);
    } else {
      await admin.query(`CREATE ROLE ${roleName} LOGIN PASSWORD ${escapeLiteral(password)}`);
    }
    // Needed on servers where the administrator is not a full superuser (most hosted ones).
    await admin.query(`GRANT ${roleName} TO CURRENT_USER`).catch(() => {});
    await createMissingDatabases(admin, [database, testDatabase], role);
    return password;
  } finally {
    await admin.end();
  }
}

async function main() {
  const env = dotenv.parse(readEnv());
  const port = process.env.PORT || env.PORT || 3000;
  const oldFile = process.env.DB_PATH || env.DB_PATH;

  if (await appIsRunning(port)) {
    throw new Error('MailPulse is running. Stop it first (Ctrl+C in its window), then run this again, so nothing new is missed.');
  }

  let connection = getDbConfig(env);
  let toSave = null;
  if (connection?.connectionString) {
    console.log('Using the DATABASE_URL in .env.');
  } else {
    const wanted = getWanted(env);
    if (wanted.password && (await connectWithEnv(wanted))) {
      console.log(`Using the database settings in .env (database "${wanted.database}", user "${wanted.user}").`);
    } else {
      const prompter = createPrompter();
      try {
        const password = await createAsAdmin(prompter, wanted);
        if (password !== wanted.password) toSave = { DB_PASSWORD: password };
        wanted.password = password;
      } finally {
        prompter.close();
      }
    }
    const { host, port: dbPort, database, user, password } = wanted;
    connection = { host, port: dbPort, database, user, password };
    const missing = Object.entries({ DB_HOST: host, DB_PORT: dbPort, DB_NAME: database, DB_USER: user }).filter(([k]) => !env[k]);
    if (missing.length || toSave) toSave = { ...Object.fromEntries(missing), ...toSave };
  }

  await copyOldData(connection, oldFile);

  // Last, so that a failed copy never leaves the app pointing at an empty database.
  if (toSave) {
    saveEnv(toSave);
    console.log('Saved the connection in .env.');
  }
  console.log('\nAll set. Start MailPulse with:  npm start');
}

main().catch((err) => {
  const reason =
    err.code === '28P01'
      ? 'PostgreSQL did not accept that user name or password.'
      : err.code === 'ECONNREFUSED'
        ? 'Could not reach PostgreSQL. Check that it is running and that the server and port are right.'
        : err.message || err.code;
  console.error(`\nSetup did not finish: ${reason}`);
  process.exitCode = 1;
});
