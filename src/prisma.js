// Opens the Prisma client. The tables are described in prisma/schema.prisma.
const { PrismaClient, Prisma } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');

// PostgreSQL text cannot hold the NUL character, which some emails contain.
function withoutNul(value) {
  if (typeof value === 'string') return value.includes('\u0000') ? value.replaceAll('\u0000', '') : value;
  if (Array.isArray(value)) return value.map(withoutNul);
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutNul(v)]));
  }
  return value;
}

// connection: { connectionString } or { host, port, database, user, password }
function createPrisma({ connection, schema }) {
  const adapter = new PrismaPg(
    {
      ...connection,
      max: 10,
      connectionTimeoutMillis: 10000,
      ...(schema ? { options: `-c search_path=${schema}` } : {})
    },
    {
      ...(schema ? { schema } : {}),
      // The pool replaces a dropped connection by itself; this only leaves a note.
      onPoolError: (err) => console.error('Lost a database connection:', err.message)
    }
  );
  return new PrismaClient({ adapter, errorFormat: 'minimal' }).$extends({
    query: { $allModels: { $allOperations: ({ args, query }) => query(withoutNul(args)) } }
  });
}

// Ids from the browser. Anything that cannot be an id becomes 0, which no row has, so it is simply "not found".
function toId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 && id <= 2147483647 ? id : 0;
}

const isUniqueError = (err) => err?.code === 'P2002';

const CONNECTION_CODES = new Set(['P1000', 'P1001', 'P1002', 'P1003', 'P1008', 'P1010', 'P1011', 'P1017', 'P2024', 'P2028', 'P2037']);
const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'EPIPE']);

function isConnectionError(err) {
  return (
    CONNECTION_CODES.has(err?.code) ||
    NETWORK_CODES.has(err?.code) ||
    /^(08|57P|53)/.test(err?.code || '') ||
    err instanceof Prisma.PrismaClientInitializationError ||
    /connection terminated|timeout exceeded when trying to connect|server has closed the connection/i.test(err?.message || '')
  );
}

// Plain-language version of a database error for the browser, or null when it is not a database error.
function describeDbError(err) {
  if (isConnectionError(err)) {
    return { status: 503, message: 'The database is not reachable right now. Please try again in a moment.' };
  }
  if (isUniqueError(err)) return { status: 400, message: 'That already exists.' };
  if (err?.code === 'P2025' || err?.code === 'P2003') return { status: 404, message: 'That no longer exists.' };
  if (err instanceof Prisma.PrismaClientValidationError) return { status: 400, message: 'One of the values is not valid.' };
  if (err?.name?.startsWith('PrismaClient') || err?.name === 'DriverAdapterError') {
    return { status: 500, message: 'Something went wrong while saving or loading. Please try again.' };
  }
  return null;
}

module.exports = { createPrisma, describeDbError, isConnectionError, isUniqueError, toId };
