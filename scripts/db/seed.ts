// Writes reference data (assets, instruments and platform ledger
// accounts) to the database in DATABASE_URL, and the five demo personas
// with their roles, and two withdrawal addresses for the verified
// customer. It adds no balances. Run it with: pnpm db:seed
//
// The personas have a public password and public authenticator secrets.
// They are added only to a database on this machine (localhost,
// 127.0.0.1 or ::1) or in demo mode (src/server/demo/where-people-go.ts).
// Anywhere else the seed writes the reference data alone. A demo
// deployment sets itself up through its reset route (docs/deploy.md).
import '../load-env'

import { PERSONAS } from '~domain/demo/personas'
import { EnvError } from '~lib/env'
import { getUserProvisioner } from '~server/auth'
import { closeDb, getDb } from '~server/db/client'
import {
  PERSONA_ADDRESSES,
  seedPersonaAddresses,
  seedPersonas,
  seedReferenceData,
} from '~server/db/seed'
import { PERSONA_PASSWORD } from '~server/demo/credentials'
import { demoPeoplePlace } from '~server/demo/where-people-go'

async function main() {
  // Before the database is touched: the personas include an ops admin
  // whose credentials anyone can read
  const place = demoPeoplePlace()
  if (place === null) {
    console.log(
      'This database is not on this machine and demo mode is off, so the seed writes reference data only. The demo people have a public password, and they are added only to a database on this machine or in demo mode.'
    )
  }

  try {
    const db = getDb()
    await seedReferenceData(db)
    console.log('Reference data is in place.')
    if (place === null) return

    await seedPersonas(db, getUserProvisioner())
    await seedPersonaAddresses(db)
    if (place === 'demo mode') {
      // The sign-in form refuses them in demo mode: no password to print
      console.log(
        'The demo people are in place. In demo mode they are entered from the /demo page.'
      )
      return
    }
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
  console.error(error instanceof EnvError ? error.message : error)
  process.exitCode = 1
})
