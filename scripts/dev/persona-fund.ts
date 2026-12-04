// Gives a demo persona a settled balance, so a flow can be tried by hand
// on a laptop before there is a way to get money in through the product.
//
//   pnpm persona:fund jordan 250.00
//   pnpm persona:fund jordan 50 ACUSD
//
// It posts ledger entries with no transfer behind them: no transfer
// row, no screening and no provider. That is fine for a local database
// and wrong anywhere else, which is why it runs only against a database
// on this machine or in demo mode (src/server/demo/where-people-go.ts).
import '../load-env'

import { formatDecimal } from '~domain/money/decimal'
import { EnvError } from '~lib/env'
import { closeDb, getDb } from '~server/db/client'
import {
  fundPersona,
  PERSONA_FUND_USAGE,
  PersonaFundError,
  refuseElsewhere,
} from '~server/db/persona-fund'
import {
  demoDatabaseRefusal,
  demoPeoplePlace,
} from '~server/demo/where-people-go'
import { customerBalances } from '~server/ledger/balances'

async function main() {
  // The refusal comes first, whatever was typed, and before the
  // database handle is made
  const place = demoPeoplePlace()
  refuseElsewhere({ allowed: place !== null })
  const [key, amount, asset, ...rest] = process.argv.slice(2)
  if (!key || !amount || rest.length > 0) {
    throw new PersonaFundError(PERSONA_FUND_USAGE)
  }

  try {
    const db = getDb()
    // In demo mode, only the demo's own database, holding only its people
    if (place === 'demo mode') {
      const refusal = await demoDatabaseRefusal(db)
      if (refusal) throw new PersonaFundError(refusal)
    }
    const result = await fundPersona(
      db,
      { key, amount, asset },
      { allowed: true }
    )
    const held = (await customerBalances(db, result.customer.id)).find(
      (balance) => balance.asset.code === result.asset
    )
    const scale = held?.asset.scale ?? 0

    console.log(
      `${result.persona.name} has ${formatDecimal(result.amount, scale)} ${result.asset} more, settled.`
    )
    if (held) {
      console.log(
        `Available now: ${formatDecimal(held.available, scale)} ${result.asset}.`
      )
    }
    console.log(
      `Posted ${result.journals.join(', ')} under ${result.reference}.`
    )
    console.log(
      'These are ledger entries with no transfer behind them. For local use only.'
    )
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  // A refusal is a sentence for a person. Anything else is a bug or a
  // database that is not there, and shows as it is.
  console.error(
    error instanceof PersonaFundError || error instanceof EnvError
      ? error.message
      : error
  )
  process.exitCode = 1
})
