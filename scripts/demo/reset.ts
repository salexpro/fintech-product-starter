// Resets the public demo by hand, in the database in DATABASE_URL: the
// same reset the nightly route runs (src/server/demo/reset.ts), without
// waiting for the night and without its 6 hour skip.
//
//   pnpm demo:reset
//
// It empties every table of the app's data and builds the demo world
// again, in one transaction. It runs in demo mode only. On a database
// that is not the demo's yet and holds nobody but the demo personas, it
// marks it and builds its first world, as the route does; it refuses
// any other. It is for a database on this machine: a deployment is
// reset through its route or the fallback workflow, which use its own
// secrets, so none of them is ever given to a script. It refuses an
// AUTH_SECRET that cannot read the authenticators the database holds.
// See docs/runbooks/demo-reset.md.
import '../load-env'

import { EnvError } from '~lib/env'
import { closeDb, getDb } from '~server/db/client'
import { AuthenticatorKeyMismatchError } from '~server/demo/authenticator-key'
import {
  NotDemoDatabaseError,
  OtherPeopleInDatabaseError,
} from '~server/demo/meta'
import { StrangersInDatabaseError } from '~server/demo/strangers'
import { demoMode } from '~server/demo/mode'
import {
  DemoModeOffError,
  DemoResetBusyError,
  resetDemo,
} from '~server/demo/reset'
import { validateEnv } from '~server/env'

/** The script will not go on. The message says why, for a person. */
class Refusal extends Error {
  override name = 'Refusal'
}

async function main() {
  // The checks the app makes at boot, and demo mode, before the
  // database is touched
  const env = validateEnv()
  if (!demoMode(env)) {
    throw new Refusal(
      'pnpm demo:reset empties the database of the public demo and builds its world again, and runs only in demo mode. Set DEMO_MODE=on, with the settings of the demo.'
    )
  }

  try {
    const result = await resetDemo(getDb(), new Date())
    if (result.status === 'reset') {
      console.log(
        `The demo was reset in ${result.durationMs} ms. This is world ${result.meta.epoch}, built ${result.meta.resetAt?.toISOString()}.`
      )
    } else if (result.status === 'built') {
      console.log(
        `The database was set up as the demo in ${result.durationMs} ms, and its world built. This is world 1, built ${result.meta.seededAt.toISOString()}.`
      )
    }
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  // A refusal is a sentence for a person. Anything else is a bug or a
  // database that is not there, and shows as it is.
  console.error(
    error instanceof Refusal ||
      error instanceof DemoModeOffError ||
      error instanceof NotDemoDatabaseError ||
      error instanceof OtherPeopleInDatabaseError ||
      error instanceof StrangersInDatabaseError ||
      error instanceof AuthenticatorKeyMismatchError ||
      error instanceof DemoResetBusyError ||
      error instanceof EnvError
      ? error.message
      : error
  )
  process.exitCode = 1
})
