// Writes reference data (assets, instruments and platform ledger
// accounts) to the database in DATABASE_URL, and the five demo personas
// with their roles, and two withdrawal addresses for the verified
// customer. It adds no balances. Run it with: pnpm db:seed
//
// The personas have a public password and public authenticator secrets.
// In production they are left out. --personas adds them there only in
// demo mode, and a demo deployment is set up with pnpm demo:seed.
import '../load-env'

import { PERSONAS } from '~domain/demo/personas'
import { getUserProvisioner } from '~server/auth'
import { closeDb, getDb } from '~server/db/client'
import {
  PERSONA_ADDRESSES,
  seedPersonaAddresses,
  seedPersonas,
  seedReferenceData,
} from '~server/db/seed'
import { PERSONA_PASSWORD } from '~server/demo/credentials'
import { demoMode } from '~server/demo/mode'
import { serverEnv } from '~server/env'

/** The script will not go on. The message says why, for a person. */
class Refusal extends Error {
  override name = 'Refusal'
}

async function main() {
  const env = serverEnv()
  const production = env.NODE_ENV === 'production'
  const askedForPersonas = process.argv.includes('--personas')
  // Before the database is touched: the personas include an ops admin
  // whose credentials anyone can read
  if (production && askedForPersonas && !demoMode(env)) {
    throw new Refusal(
      'pnpm db:seed --personas adds the demo personas, whose password and authenticator secrets are public, and in production it runs only in demo mode. Set up a demo deployment with pnpm demo:seed.'
    )
  }
  const withPersonas = !production || askedForPersonas

  try {
    const db = getDb()
    await seedReferenceData(db)
    console.log('Reference data is in place.')

    if (!withPersonas) {
      console.log(
        'Skipped the demo personas: this is production. A demo deployment sets them up with pnpm demo:seed.'
      )
      return
    }
    if (production) {
      console.warn(
        'Adding the demo personas in production. Their password and authenticator secrets are public.'
      )
    }
    await seedPersonas(db, getUserProvisioner())
    await seedPersonaAddresses(db)
    console.log(
      `The demo personas are in place. They all sign in with the password "${PERSONA_PASSWORD}".`
    )
    for (const persona of PERSONAS) {
      const identity = !persona.roles.includes('customer')
        ? ''
        : persona.verified
          ? ', identity verified'
          : ', identity not verified yet'
      console.log(
        `  ${persona.email.padEnd(26)} ${persona.roles.join(', ').padEnd(13)} ${
          persona.authenticator
            ? `code: pnpm persona:code ${persona.key}`
            : 'no authenticator yet'
        }${identity}`
      )
    }
    console.log(
      `The verified customers can send ACUSD to ${PERSONA_ADDRESSES.map(
        ({ label }) => label
      ).join(' and ')} at once. Screening holds a send to the watched one.`
    )
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  console.error(error instanceof Refusal ? error.message : error)
  process.exitCode = 1
})
