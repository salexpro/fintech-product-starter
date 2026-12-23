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
import { closeDb, getDb, withTx, type Db } from '~server/db/client'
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
import { closeLedger } from '~server/ledger/tigerbeetle/client'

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
    const fund = (executor: Db) =>
      fundPersona(executor, { key, amount, asset }, { allowed: true })
    // In demo mode, only the demo's own database, holding only its
    // people: checked under a lock, and funded in the same transaction
    const result =
      place === 'demo mode'
        ? await withTx(db, async (tx) => {
            const refusal = await demoDatabaseRefusal(tx)
            if (refusal) throw new PersonaFundError(refusal)
            // Its own transaction is a savepoint of this one
            return fund(tx as unknown as Db)
          })
        : await fund(db)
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
    // An open client would keep the script from ending
    closeLedger()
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
