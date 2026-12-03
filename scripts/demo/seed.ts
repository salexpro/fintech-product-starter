// Sets up the database of the public demo, in the database in
// DATABASE_URL. Run it once on a new, migrated database:
//
//   pnpm demo:seed
//
// It writes the reference data and the five demo personas, as
// `pnpm db:seed` does, and then the record that makes the database the
// demo's (demo_meta, see src/server/demo/meta.ts). The nightly reset
// empties a database only when that record is there.
//
// It runs in demo mode only, on the settings the app itself would start
// with (see docs/demo.md), and it refuses a database that holds people
// who are not demo personas: once marked, a database is emptied every
// night. Safe to run again on the demo database.
import '../load-env'

import { notInArray } from 'drizzle-orm'

import { PERSONAS } from '~domain/demo/personas'
import { EnvError } from '~lib/env'
import { getUserProvisioner } from '~server/auth'
import { closeDb, getDb, withTx } from '~server/db/client'
import { authUser } from '~server/db/schema'
import {
  seedPersonaAddresses,
  seedPersonas,
  seedReferenceData,
} from '~server/db/seed'
import { demoMeta, markDemoDatabase } from '~server/demo/meta'
import { demoMode } from '~server/demo/mode'
import { validateEnv } from '~server/env'

/** The script will not go on. The message says why, for a person. */
class Refusal extends Error {
  override name = 'Refusal'
}

async function main() {
  // The same check the app makes at boot: in demo mode it refuses the
  // settings the demo cannot run on
  const env = validateEnv()
  if (!demoMode(env)) {
    throw new Refusal(
      'pnpm demo:seed sets up the database of the public demo, and runs only in demo mode. Set DEMO_MODE=on, or use pnpm db:seed for a local database.'
    )
  }

  try {
    const db = getDb()

    if (!(await demoMeta(db))) {
      const [stranger] = await db
        .select({ id: authUser.id })
        .from(authUser)
        .where(
          notInArray(
            authUser.id,
            PERSONAS.map((persona) => persona.id)
          )
        )
        .limit(1)
      if (stranger) {
        throw new Refusal(
          'This database holds people who are not demo personas. pnpm demo:seed marks a database as the demo, and the nightly reset empties it. Use a new, empty database for the demo.'
        )
      }
    }

    await seedReferenceData(db)
    await seedPersonas(db, getUserProvisioner())
    await seedPersonaAddresses(db)
    const meta = await withTx(db, (tx) => markDemoDatabase(tx, new Date()))

    console.log('Reference data and the five demo personas are in place.')
    console.log(
      `This is the demo database, set up ${meta.seededAt.toISOString()}, epoch ${meta.epoch}.`
    )
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  // A refusal is a sentence for a person. Anything else is a bug or a
  // database that is not there, and shows as it is.
  console.error(
    error instanceof Refusal || error instanceof EnvError
      ? error.message
      : error
  )
  process.exitCode = 1
})
