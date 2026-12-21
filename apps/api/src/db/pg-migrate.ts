/**
 * PostgreSQL 16 + pgvector migration runner & connection helper.
 * Used when DB_DRIVER=postgres / DATABASE_URL is configured (Docker Compose or managed Postgres).
 *
 * Usage:
 *   DATABASE_URL=postgresql://user:pass@host:5432/marketsphere npm --workspace apps/api run migrate:pg
 */
import fs from 'node:fs';
import path from 'node:path';

export interface PgClientLike {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
  release: () => void;
}

export interface PgPoolLike {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
  connect: () => Promise<PgClientLike>;
  end: () => Promise<void>;
}

export async function runPostgresMigrations(databaseUrl: string, migrationsDir?: string): Promise<string[]> {
  // Dynamically require 'pg' so zero-dependency SQLite test environments still boot without native build friction
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Pool } = require('pg') as { Pool: new (opts: { connectionString: string }) => PgPoolLike };
  const pool = new Pool({ connectionString: databaseUrl });
  const dir = migrationsDir || path.resolve(__dirname, '../../../../database/migrations');
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    for (const file of files) {
      const check = await client.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [file]);
      if (check.rows.length > 0) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration failed (${file}): ${String(err)}`);
      }
    }
  } finally {
    client.release();
    await pool.end();
  }
  return applied;
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required to run PostgreSQL migrations.');
    process.exit(1);
  }
  runPostgresMigrations(url)
    .then((list) => {
      console.log(list.length ? `Applied PostgreSQL migrations: ${list.join(', ')}` : 'PostgreSQL schema already up to date.');
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
