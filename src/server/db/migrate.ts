import 'server-only'

import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { fileURLToPath } from 'node:url'

import type { Db } from './client'

/** Where drizzle-kit writes the SQL files (see drizzle.config.ts). */
export const migrationsFolder = fileURLToPath(
  new URL('./migrations', import.meta.url)
)

/**
 * Applies every migration that has not run yet, in one transaction.
 * Applied migrations are recorded in drizzle.__drizzle_migrations.
 */
export async function runMigrations(db: Db) {
  await migrate(db, { migrationsFolder })
}
