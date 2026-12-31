// Copies everything from the old SQLite file into an empty PostgreSQL database.
// All or nothing: if any row fails, PostgreSQL is left as it was. The old file is only read.
const { DatabaseSync } = require('node:sqlite');
const { Prisma } = require('@prisma/client');

// Parents come before the rows that point at them.
const TABLES = {
  settings: 'Setting',
  templates: 'Template',
  contacts: 'Contact',
  sender_accounts: 'SenderAccount',
  campaigns: 'Campaign',
  campaign_recipients: 'Recipient',
  replies: 'Reply',
  pop3_seen_uids: 'Pop3SeenUid',
  users: 'User',
  sessions: 'Session',
  email_opens: 'EmailOpen'
};
const BATCH = 200;

const accessor = (model) => model[0].toLowerCase() + model.slice(1);

async function hasData(db) {
  for (const model of Object.values(TABLES)) {
    if (await db[accessor(model)].findFirst()) return true;
  }
  return false;
}

async function importSqlite(db, file) {
  const old = new DatabaseSync(file, { readOnly: true });
  try {
    // One steady view of the old data for the whole copy.
    old.exec('BEGIN');
    const problems = old.prepare('PRAGMA foreign_key_check').all();
    if (problems.length) {
      throw new Error(`The old data has ${problems.length} broken link(s), first in "${problems[0].table}". Nothing was copied.`);
    }

    return await db.$transaction(
      async (tx) => {
        if (await hasData(tx)) throw new Error('The PostgreSQL database already has data in it. Nothing was copied.');

        const counts = {};
        for (const [table, model] of Object.entries(TABLES)) {
          const oldColumns = old.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((c) => c.name);
          if (!oldColumns.length) continue;
          const types = new Map(
            Prisma.dmmf.datamodel.models
              .find((m) => m.name === model)
              .fields.filter((f) => f.kind === 'scalar')
              .map((f) => [f.name, f.type])
          );
          const unknown = oldColumns.filter((c) => !types.has(c));
          if (unknown.length) throw new Error(`"${table}" has a column this version does not know: ${unknown.join(', ')}`);

          // A campaign can outlive the account it was sent from; it then points at no account.
          const accountIds =
            table === 'campaigns' ? new Set(old.prepare('SELECT id FROM sender_accounts').all().map((a) => a.id)) : null;

          const target = tx[accessor(model)];
          let count = 0;
          let batch = [];
          const save = async () => {
            if (batch.length) await target.createMany({ data: batch });
            batch = [];
          };
          for (const row of old.prepare(`SELECT * FROM ${table}`).iterate()) {
            const data = {};
            for (const [name, value] of Object.entries(row)) {
              if (value === null) data[name] = null;
              else data[name] = types.get(name) === 'Int' ? Math.round(Number(value)) : String(value);
            }
            if (accountIds && !accountIds.has(data.sender_account_id)) data.sender_account_id = null;
            batch.push(data);
            count += 1;
            if (batch.length === BATCH) await save();
          }
          await save();

          const saved = await target.count();
          if (saved !== count) throw new Error(`"${table}": expected ${count} rows but found ${saved}. Nothing was copied.`);
          counts[table] = count;

          if (types.has('id')) {
            // New rows continue after the highest number ever used, so ids are never reused.
            const highest = (await target.aggregate({ _max: { id: true } }))._max.id || 0;
            const everUsed = old.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table)?.seq || 0;
            const next = Math.max(highest, Number(everUsed)) + 1;
            await tx.$executeRaw`SELECT setval(pg_get_serial_sequence(${table}, 'id'), ${next}::bigint, false)`;
          }
        }
        return counts;
      },
      { maxWait: 15000, timeout: 30 * 60 * 1000 }
    );
  } finally {
    old.close();
  }
}

module.exports = { importSqlite, hasData };
