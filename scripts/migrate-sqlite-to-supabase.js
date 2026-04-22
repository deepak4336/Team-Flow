const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..');
const SQLITE_DB_PATH = process.env.SQLITE_DB_PATH || path.join(ROOT, 'data', 'app.db');
const DATABASE_URL = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '';
const SCHEMA_PATH = path.join(ROOT, 'db', 'schema.sql');

if (!DATABASE_URL) {
  throw new Error('Set SUPABASE_DB_URL or DATABASE_URL before running the SQLite to Supabase migration.');
}

if (!fs.existsSync(SQLITE_DB_PATH)) {
  throw new Error(`SQLite database not found at ${SQLITE_DB_PATH}`);
}

const sqlite = new DatabaseSync(SQLITE_DB_PATH);
const pg = new Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL.includes('sslmode=disable') ? false : { rejectUnauthorized: false }
});

const tableOrder = [
  'departments',
  'categories',
  'form_fields',
  'sla_policies',
  'settings',
  'users',
  'sessions',
  'api_keys',
  'tickets',
  'ticket_comments',
  'attachments',
  'ticket_history',
  'email_events',
  'audit_logs'
];

const identityTables = new Set([
  'departments',
  'categories',
  'form_fields',
  'sla_policies',
  'users',
  'sessions',
  'api_keys',
  'tickets',
  'ticket_comments',
  'attachments',
  'ticket_history',
  'email_events',
  'audit_logs'
]);

function coerceValue(table, column, value) {
  if (value == null) return null;
  const jsonColumns = new Set(['options_json', 'pause_statuses_json', 'setting_value', 'permissions_json', 'form_data_json', 'details_json']);
  const boolColumns = new Set(['is_required', 'active', 'escalated', 'is_internal']);

  if (jsonColumns.has(column)) {
    return typeof value === 'string' ? value : JSON.stringify(value);
  }
  if (boolColumns.has(column)) {
    return Boolean(value);
  }
  if (column.endsWith('_at') || column === 'created_at' || column === 'updated_at' || column === 'expires_at') {
    return value;
  }
  if (table === 'settings' && column === 'setting_key') {
    return String(value);
  }
  return value;
}

async function main() {
  console.log(`Reading SQLite data from ${SQLITE_DB_PATH}`);
  await pg.query(fs.readFileSync(SCHEMA_PATH, 'utf8'));

  for (const table of tableOrder) {
    const rows = sqlite.prepare(`SELECT * FROM ${table}`).all();
    if (!rows.length) {
      console.log(`Skipping ${table}: no rows`);
      continue;
    }

    const columns = Object.keys(rows[0]);
    const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
    const quotedColumns = columns.map((column) => `"${column}"`).join(', ');
    const sql = `INSERT INTO ${table} (${quotedColumns}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;

    for (const row of rows) {
      const values = columns.map((column) => coerceValue(table, column, row[column]));
      await pg.query(sql, values);
    }

    if (identityTables.has(table)) {
      await pg.query(`
        SELECT setval(
          pg_get_serial_sequence($1, 'id'),
          COALESCE((SELECT MAX(id) FROM ${table}), 1),
          true
        )
      `, [table]);
    }

    console.log(`Migrated ${rows.length} row(s) into ${table}`);
  }

  await pg.end();
  sqlite.close();
  console.log('SQLite to Supabase migration completed.');
}

main().catch(async (error) => {
  console.error(error);
  await pg.end().catch(() => {});
  process.exit(1);
});
