// Writes reference data (assets, instruments and platform ledger
// accounts) to the database in DATABASE_URL. It adds no customers and no
// balances. Run it with: pnpm db:seed
import '../load-env'

import { closeDb, getDb } from '~server/db/client'
import { seedReferenceData } from '~server/db/seed'

async function main() {
  try {
    await seedReferenceData(getDb())
    console.log('Reference data is in place.')
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
