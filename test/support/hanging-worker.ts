// A process that does one step of a flow, and stops for good right after
// TigerBeetle took it, before Postgres is told to commit. A test starts it,
// waits until it says so, and kills it (killed-worker.integration.test.ts):
//
//   hanging-worker.ts <the clock of the app> <customer id> <idempotency key>
//   hanging-worker.ts <the clock of the app>
//
// The first asks for a withdrawal of 40 dollars. The second is one run of
// background work.
import { getDb, withTx } from '~server/db/client'
import { setRouteRuntime } from '~server/http/runtime'
import { tigerBeetle } from '~server/ledger/tigerbeetle/client'
import { createWithdrawal } from '~server/transfers/create'
import { newWorkerId, runBackgroundWork } from '~server/work/run'

const [clock, customerId, idempotencyKey] = process.argv.slice(2)
const now = new Date(clock)
const db = getDb()
setRouteRuntime({ databaseConfigured: true, db, now: () => now })

const send = tigerBeetle.createTransfers
tigerBeetle.createTransfers = async (chain) => {
  await send(chain)
  process.stdout.write('TigerBeetle has it\n')
  return new Promise(() => {})
}

const step = customerId
  ? withTx(db, (tx) =>
      createWithdrawal(tx, {
        customerId,
        amount: 40_00n,
        fundingSourceId: 'fs_demo_checking',
        idempotencyKey,
        actor: { type: 'system' },
        now,
      })
    )
  : runBackgroundWork(db, {
      budgetMs: 20_000,
      workerId: newWorkerId('test'),
      now: () => now,
    })
// Reached only by a step that failed, or had no chain to send
void step
  .then(() => new Error('Nothing was posted'))
  .catch((error: unknown) => error)
  .then((error) => {
    console.error(error)
    process.exit(1)
  })
