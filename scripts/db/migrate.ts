// Applies pending migrations to the database in DATABASE_URL.
// Run it with: pnpm db:migrate
import '../load-env'

import { closeDb, getDb } from '~server/db/client'
import { runMigrations } from '~server/db/migrate'

async function main() {
  try {
    await runMigrations(getDb())
    console.log('Migrations are up to date.')
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
