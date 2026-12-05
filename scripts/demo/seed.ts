// Sets up the database of the public demo, in the database in
// DATABASE_URL. Run it once on a new, migrated database:
//
//   pnpm demo:seed
//
// It writes the reference data and the five demo personas, as
// `pnpm db:seed` does, then the record that makes the database the
// demo's (demo_meta, see src/server/demo/meta.ts), and then the demo
// world: Jordan Lee's history and the made-up customers whose work
// waits in the ops queues (src/server/demo/world). The nightly reset
// empties a database only when that record is there, and builds the
// same world again.
//
// It runs in demo mode only, on the settings the app itself would start
// with (see docs/demo.md), and it refuses a database that holds people
// who are not demo personas: once marked, a database is emptied every
// night. Safe to run again on the demo database: a world that is there
// already is left as it is, and `pnpm demo:reset` builds it again.
import '../load-env'

import { PERSONAS } from '~domain/demo/personas'
import { EnvError } from '~lib/env'
import { getUserProvisioner } from '~server/auth'
import { closeDb, getDb, withTx, type Db } from '~server/db/client'
import {
  seedPersonaAddresses,
  seedPersonas,
  seedReferenceData,
} from '~server/db/seed'
import {
  demoMeta,
  markDemoDatabase,
  OtherPeopleInDatabaseError,
  othersInDatabase,
} from '~server/demo/meta'
import {
  assertOnlyDemoPeople,
  StrangersInDatabaseError,
} from '~server/demo/strangers'
import {
  assertPersonaAuthenticatorsReadable,
  AuthenticatorKeyMismatchError,
} from '~server/demo/authenticator-key'
import { demoMode } from '~server/demo/mode'
import {
  buildMissingWorld,
  DemoResetBusyError,
  lockDemo,
} from '~server/demo/reset'
import { worldTimeline } from '~server/demo/world'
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

    // The world is built as of now. The personas are verified, and
    // given their addresses, before its history starts, as the reset
    // does it.
    const now = new Date()
    const { longAgo } = worldTimeline(now)
    const provision = getUserProvisioner()

    // The checks, the personas and the mark in one transaction, under
    // the reset's lock: nothing is written unless all of it is
    const meta = await withTx(db, async (tx) => {
      await lockDemo(tx)
      if (await demoMeta(tx)) {
        // A marked database that now holds other people is left alone
        await assertOnlyDemoPeople(tx)
      } else {
        // markDemoDatabase checks again, under its lock, before it marks
        const others = await othersInDatabase(tx)
        if (others.length > 0) throw new OtherPeopleInDatabaseError(others)
      }
      // The personas are written again below. Given another key than
      // the one their authenticators were written with, this would lock
      // them out of the deployment, which cannot read what it writes
      await assertPersonaAuthenticatorsReadable(tx)
      const marked = await markDemoDatabase(tx, now)
      // The seed steps open a transaction per persona: savepoints here
      const inner = tx as unknown as Db
      await seedReferenceData(tx)
      await seedPersonas(inner, provision, PERSONAS, longAgo)
      await seedPersonaAddresses(inner, PERSONAS, longAgo)
      return marked
    })
    console.log('Reference data and the five demo personas are in place.')
    console.log(
      `This is the demo database, set up ${meta.seededAt.toISOString()}, epoch ${meta.epoch}.`
    )

    // After the mark: the made-up customers of the world are not
    // personas, and a database is marked only while it holds none
    const world = await buildMissingWorld(db, now, { provision })
    console.log(
      world === 'built'
        ? 'The demo world is built.'
        : 'The demo world is there already. Run pnpm demo:reset to build it again.'
    )
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  // A refusal is a sentence for a person. Anything else is a bug or a
  // database that is not there, and shows as it is.
  console.error(
    error instanceof Refusal ||
      error instanceof EnvError ||
      error instanceof OtherPeopleInDatabaseError ||
      error instanceof StrangersInDatabaseError ||
      error instanceof AuthenticatorKeyMismatchError ||
      error instanceof DemoResetBusyError
      ? error.message
      : error
  )
  process.exitCode = 1
})
