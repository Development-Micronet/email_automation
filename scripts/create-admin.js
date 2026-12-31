// Usage:
//   npm run create-admin                                  (asks for details)
//   npm run create-admin -- --email you@co.com --password "Secret123" --name "Your Name"
// If the email already exists, its password is reset (handy when someone forgets it).
require('dotenv').config();
const readline = require('node:readline');
const { initDb, closeDb } = require('../src/db');
const { setupFromEnv } = require('../src/dbSetup');
const { upsertUser } = require('../src/auth');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function ask(rl, q) {
  return new Promise((resolve) => rl.question(q, resolve));
}

(async () => {
  let email = arg('email');
  let password = arg('password');
  let name = arg('name');
  if (!email || !password) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    name = name || (await ask(rl, 'Name: '));
    email = email || (await ask(rl, 'Email (used to sign in): '));
    password = password || (await ask(rl, 'Password (8+ chars, letter + number): '));
    rl.close();
  }
  try {
    // Before the very first start, the old data has to be copied first.
    await setupFromEnv({ onlyIfNew: true });
    await initDb();
    const res = await upsertUser({ email, name, password, role: 'admin', reset: true });
    console.log(res.created ? `Admin created: ${email}` : `Admin already existed - password updated: ${email}`);
    console.log('Now run: npm start   and sign in at http://localhost:3000');
  } catch (err) {
    console.error('Error:', err.message);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
})();
