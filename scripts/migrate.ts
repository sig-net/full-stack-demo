// Applies the `drizzle` migration to the database at DB_CONNECTION_STRING. The production image
// runs it before the server starts, where drizzle-kit is absent, so it imports only production
// dependencies and runs from the image's working directory, where `drizzle` sits.

import { readMigrationFiles } from 'drizzle-orm/migrator'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'

const MIGRATIONS_FOLDER = 'drizzle'

const connectionString = process.env.DB_CONNECTION_STRING
if (connectionString === undefined) {
  throw new Error('DB_CONNECTION_STRING is required')
}

const pool = new Pool({ connectionString })
try {
  if (await holdsAnotherMigration(pool)) {
    console.log('The database holds another migration than this build: dropping it')
    await pool.query(
      'DROP SCHEMA public CASCADE; DROP SCHEMA drizzle CASCADE; CREATE SCHEMA public',
    )
  }
  await migrate(drizzle({ client: pool }), { migrationsFolder: MIGRATIONS_FOLDER })
} finally {
  await pool.end()
}

/**
 * Whether drizzle recorded migrations whose hashes differ from this build's, as after every schema
 * change, since `yarn db:generate` regenerates `0000_schema`.
 */
async function holdsAnotherMigration(client: Pool): Promise<boolean> {
  const { rows: tables } = await client.query<{ table: string | null }>(
    `SELECT to_regclass('drizzle.__drizzle_migrations') AS table`,
  )
  if (tables[0]?.table == null) {
    return false
  }
  const { rows } = await client.query<{ hash: string }>(
    'SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id',
  )
  const recorded = rows.map((row) => row.hash).join()
  const bundled = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER })
    .map((migration) => migration.hash)
    .join()
  return recorded !== bundled
}
