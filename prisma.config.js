// Used by the Prisma command line (migrations, Studio). Takes the database from the DB_ settings in .env.
require('dotenv').config({ quiet: true });
const { defineConfig } = require('prisma/config');
const { getDbUrl } = require('./src/dbConfig');

module.exports = defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.PRISMA_TARGET_URL || getDbUrl() }
});
