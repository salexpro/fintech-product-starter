// Writes reference data (assets, instruments and platform ledger
// accounts) to the database in DATABASE_URL, and the five demo personas
// with their roles, and two withdrawal addresses for the verified
// customer. It adds no balances. Run it with: pnpm db:seed
//
// The personas have a public password and public authenticator secrets.
// In production they are left out unless you pass --personas, which is
// for a demo deployment and nothing else.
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
import { serverEnv } from '~server/env'

async function main() {
  const production = serverEnv().NODE_ENV === 'production'
  const withPersonas = !production || process.argv.includes('--personas')

  try {
    const db = getDb()
    await seedReferenceData(db)
    console.log('Reference data is in place.')

    if (!withPersonas) {
      console.log(
        'Skipped the demo personas: this is production. Pass --personas to add them to a demo deployment.'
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
  console.error(error)
  process.exitCode = 1
})
