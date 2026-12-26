// Compares the two stores of the ledger on this machine: the same journals
// through the same post(), each in a transaction of its own.
//
//   pnpm ledger:bench
//   pnpm ledger:bench --rounds 9 --seconds 5
//
// It starts a Postgres and a TigerBeetle in Docker, each with its own
// defaults, and removes them. To measure servers of your own, name one of them
// or both:
//
//   BENCH_DATABASE_URL=postgres://... pnpm ledger:bench
//   BENCH_TIGERBEETLE_ADDRESSES=10.0.0.1:3001,10.0.0.2:3001 pnpm ledger:bench
//
// On that Postgres it makes databases and drops them, and writes to no other.
// Nothing in TigerBeetle can be deleted, so name one that was made for this,
// with cluster id 0, and not the one in docker-compose.yml. The settings of
// the app are not read (bench-servers.ts).
//
// What it measures, with 1, 8 and 32 posts at once:
//
//   Postgres            the ledger in Postgres
//   TigerBeetle         the ledger in TigerBeetle, with its register
//   TigerBeetle alone   the same transfers, with no Postgres, no guard and no
//                       request for the accounts: the most this design could
//                       reach
//
// And the last once more in full requests, which is how TigerBeetle is meant
// to be fed.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { getContainerRuntimeClient } from 'testcontainers'
import {
  CreateTransferStatus,
  id,
  TransferFlags,
  type Transfer,
} from 'tigerbeetle-node'

import { customerAccountCode, PLATFORM_ACCOUNTS } from '~domain/ledger/accounts'
import { ASSET_LEDGERS, journalCode } from '~domain/ledger/codes'
import type { Journal } from '~domain/ledger/journal'
import { pairsOf, type PairSide } from '~domain/ledger/pairs'
import type { LedgerStore } from '~domain/ledger/stores'
import {
  depositInitiated,
  depositSettled,
  withdrawalLocked,
} from '~domain/ledger/templates'
import { EnvError } from '~lib/env'
import { createDb, createPool, withTx, type Db } from '~server/db/client'
import { runMigrations } from '~server/db/migrate'
import { seedReferenceData } from '~server/db/seed'
import { tigerBeetleSettings } from '~server/env'
import { findAccounts, openCustomerAccount } from '~server/ledger/accounts'
import { chooseLedgerStore } from '~server/ledger/choice'
import { postgresLedger } from '~server/ledger/postgres'
import { tigerBeetleLedger } from '~server/ledger/tigerbeetle'
import { closeLedger, tigerBeetle } from '~server/ledger/tigerbeetle/client'
import {
  accountIdOf,
  namespaceTag,
  uuidToInt,
} from '~server/ledger/tigerbeetle/ids'
import { accountRecord } from '~server/ledger/tigerbeetle/records'
import { uuidV5 } from '~server/outbox/event-id'

import {
  CLUSTER_ID,
  givenServers,
  makeDatabase,
  startPostgres,
  startTigerBeetle,
  valueAt,
  type Server,
} from './bench-servers'

const USAGE =
  'Usage: pnpm ledger:bench [--rounds <number>] [--seconds <of each measurement>]'

const AT_ONCE = [1, 8, 32]
const MOST_AT_ONCE = Math.max(...AT_ONCE)

/** Each worker has its own, so that no two posts at once share a customer. */
const CUSTOMERS_EACH = 10
const customers = Array.from({ length: MOST_AT_ONCE * CUSTOMERS_EACH }, () =>
  randomUUID()
)

/** What they have before it starts. None of them runs out of it. */
const FUNDING: readonly Journal[] = customers.flatMap((customerId) => {
  const deposit = {
    transferId: randomUUID(),
    customerId,
    amount: 1_000_000_000_00n,
  }
  return [depositInitiated(deposit), depositSettled(deposit)]
})

/** Both are journals of one debit and one credit. */
const SHAPES = {
  hot: {
    title: "Hot: every journal is on the platform's bank account",
    journalOf: depositInitiated,
  },
  spread: {
    title: 'Spread out: no two posts at once share an account',
    journalOf: (input: Parameters<typeof depositInitiated>[0]) =>
      withdrawalLocked({ ...input, asset: 'USD' }),
  },
} as const
type Shape = keyof typeof SHAPES
const shapes = Object.keys(SHAPES) as Shape[]

const RUN = randomUUID()

/** One journal of this run. The same place gives the same one to each store. */
const journalAt = (
  shape: Shape,
  round: number,
  atOnce: number,
  worker: number,
  n: number
): Journal =>
  SHAPES[shape].journalOf({
    transferId: uuidV5(JSON.stringify([shape, round, atOnce, worker, n]), RUN),
    customerId: customers[worker * CUSTOMERS_EACH + (n % CUSTOMERS_EACH)],
    amount: BigInt(1 + (n % 1_000)),
  })

/** What takes back all that was made. The last thing made goes first. */
const undo: (() => Promise<unknown>)[] = []
async function undoAll() {
  closeLedger()
  for (const step of undo.splice(0).reverse()) await step()
}

interface Measured {
  perSecond: number
  /** Milliseconds, of each call. */
  took: number[]
  /** For how much of the time the one thread of Node was at work, up to 1. */
  busy: number
}

type Timed = (call: () => Promise<unknown>) => Promise<void>
type Keep = (key: string, measured: Measured) => void

/** One of the ledgers that are compared. */
interface Way {
  name: string
  post: (journal: Journal) => Promise<unknown>
}

/** Runs `work`, and measures each call that it makes through `timed`. */
async function onTheClock(
  work: (timed: Timed) => Promise<unknown>,
  journalsPerCall = 1
): Promise<Measured> {
  const took: number[] = []
  const loop = performance.eventLoopUtilization()
  const startedAt = performance.now()
  await work(async (call) => {
    const sentAt = performance.now()
    await call()
    took.push(performance.now() - sentAt)
  })
  const seconds = (performance.now() - startedAt) / 1_000
  return {
    perSecond: (took.length * journalsPerCall) / seconds,
    took,
    busy: performance.eventLoopUtilization(loop).utilization,
  }
}

/** Has `atOnce` workers post, each one journal after another, for some time. */
const measure = (
  ms: number,
  atOnce: number,
  post: (worker: number, n: number) => Promise<unknown>
) =>
  onTheClock((timed) => {
    const until = performance.now() + ms
    return Promise.all(
      Array.from({ length: atOnce }, async (_, worker) => {
        for (let n = 0; performance.now() < until; n += 1) {
          await timed(() => post(worker, n))
        }
      })
    )
  })

const LEDGERS = { postgres: postgresLedger, tigerbeetle: tigerBeetleLedger }

/** The database of an app that keeps its ledger in `store`. */
async function openApp(server: Server, store: LedgerStore) {
  const database = await makeDatabase(server)
  undo.push(database.drop)
  // Its connections stay open between the rounds
  const pool = createPool(database.url, {
    max: MOST_AT_ONCE,
    idleTimeoutMillis: 0,
  })
  undo.push(() => pool.end())
  const db = createDb(pool)
  await runMigrations(db)
  await seedReferenceData(db)
  await chooseLedgerStore(db, store)
  for (const customerId of customers) await openCustomerAccount(db, customerId)

  const post = (...journals: readonly Journal[]) =>
    withTx(db, (tx) =>
      LEDGERS[store].post(
        tx,
        { type: 'transfer', id: journals[0].reference },
        ...journals
      )
    )
  await post(...FUNDING)
  return { db, post, health: () => LEDGERS[store].health(db) }
}

/** The transfers one request to TigerBeetle takes at most, by default. */
const FULL_REQUEST = 8_189
const FULL_REQUESTS = 10

/**
 * The same journals in TigerBeetle alone, on accounts of their own. The ids
 * are those it advises, which increase, and there is no guard: with nothing
 * else to agree with, neither a hash nor a turn is needed.
 */
async function openAlone(db: Db) {
  const namespace = randomUUID()
  const buckets = ['available', 'pending', 'locked'] as const
  const accounts = await findAccounts(db, [
    PLATFORM_ACCOUNTS.bank.code,
    ...customers.map(customerAccountCode),
  ])
  const ids = new Map<string, bigint>()
  for (const account of accounts) {
    for (const bucket of buckets) {
      ids.set(
        `${account.code} ${bucket}`,
        accountIdOf(namespace, { id: account.id, asset: 'USD', bucket })
      )
    }
  }
  await tigerBeetle.createAccounts(
    accounts.flatMap((account) =>
      buckets.map((bucket) => accountRecord(namespace, account, 'USD', bucket))
    )
  )

  const idOf = ({ account, bucket }: PairSide) =>
    ids.get(`${account} ${bucket}`)!
  const transfersOf = (journal: Journal): Transfer[] =>
    pairsOf(journal).map(({ asset, amount, debit, credit }, index, pairs) => ({
      id: id(),
      debit_account_id: idOf(debit),
      credit_account_id: idOf(credit),
      amount,
      pending_id: 0n,
      user_data_128: uuidToInt(journal.reference),
      user_data_64: namespaceTag(namespace),
      user_data_32: 0,
      timeout: 0,
      ledger: ASSET_LEDGERS[asset],
      code: journalCode(journal.kind),
      flags:
        index < pairs.length - 1 ? TransferFlags.linked : TransferFlags.none,
      timestamp: 0n,
    }))
  const send = async (transfers: Transfer[]) => {
    for (const { status } of await tigerBeetle.createTransfers(transfers)) {
      if (status !== CreateTransferStatus.created) {
        throw new Error(`TigerBeetle said ${CreateTransferStatus[status]}`)
      }
    }
  }
  await send(FUNDING.flatMap(transfersOf))

  return {
    post: (journal: Journal) => send(transfersOf(journal)),
    /** Full requests, one after another, made before the clock starts. */
    postFull(shape: Shape, round: number) {
      const requests = Array.from({ length: FULL_REQUESTS }, (_, worker) =>
        Array.from({ length: FULL_REQUEST }, (_transfer, n) =>
          transfersOf(journalAt(shape, round, FULL_REQUEST, worker, n))
        ).flat()
      )
      return onTheClock(async (timed) => {
        for (const request of requests) await timed(() => send(request))
      }, FULL_REQUEST)
    },
  }
}

const whole = (value: number) => Math.round(value).toLocaleString('en-US')

const HEAD = [
  'at once',
  'ledger',
  'journals/s',
  'lowest to highest',
  'ms, median',
  'ms, 99th',
  'Node busy',
]

/** A line of the result: one measurement, from all its rounds. */
function lineOf(atOnce: string, name: string, rounds: readonly Measured[]) {
  const speeds = rounds.map(({ perSecond }) => perSecond)
  const took = rounds.flatMap((round) => round.took)
  return [
    atOnce,
    name,
    whole(valueAt(speeds)),
    `${whole(Math.min(...speeds))} to ${whole(Math.max(...speeds))}`,
    valueAt(took).toFixed(1),
    valueAt(took, 0.99).toFixed(1),
    `${whole(valueAt(rounds.map(({ busy }) => busy)) * 100)}%`,
  ]
}

function printTable(title: string, lines: readonly string[][]) {
  const all = [HEAD, ...lines]
  const widths = HEAD.map((_, column) =>
    Math.max(...all.map((cells) => cells[column].length))
  )
  console.log(`\n${title}\n`)
  for (const cells of all) {
    const padded = cells.map((cell, column) =>
      column === 1 ? cell.padEnd(widths[column]) : cell.padStart(widths[column])
    )
    console.log(padded.join('  '))
  }
}

async function printMachine(
  { postgres, tigerbeetle }: Record<LedgerStore, Server>,
  usesDocker: boolean
) {
  const gib = (bytes: number) => `${whole(bytes / 1024 ** 3)} GiB`
  const { dependencies } = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
  ) as { dependencies: Record<string, string> }
  const containers = async () => {
    const { info } = await getContainerRuntimeClient()
    const { operatingSystem, cpus, memory } = info.containerRuntime
    return `${operatingSystem}, ${cpus} cores, ${gib(memory)}`
  }
  const facts = {
    Machine: `${os.cpus()[0].model}, ${os.cpus().length} cores, ${gib(os.totalmem())}, ${os.type()} ${os.release()}, Node ${process.versions.node}`,
    ...(usesDocker && { Containers: await containers() }),
    Postgres: `${postgres.version}, ${postgres.replicas}. ${postgres.durability}`,
    TigerBeetle: `${tigerbeetle.version}, client ${dependencies['tigerbeetle-node']}, ${tigerbeetle.replicas}. ${tigerbeetle.durability}`,
  }
  for (const [name, fact] of Object.entries(facts)) {
    console.log(`${name.padEnd(12)} ${fact}`)
  }
}

function readOptions() {
  try {
    const { values } = parseArgs({
      options: {
        rounds: { type: 'string', default: '5' },
        seconds: { type: 'string', default: '3' },
      },
    })
    const [rounds, seconds] = [Number(values.rounds), Number(values.seconds)]
    if (Number.isInteger(rounds) && rounds > 0 && seconds > 0) {
      return { rounds, seconds }
    }
  } catch {
    // An option it does not have
  }
  throw new EnvError(USAGE)
}

async function main() {
  const { rounds, seconds } = readOptions()
  const given = givenServers(process.env)
  const started = async (starting: Promise<Server>) => {
    const server = await starting
    undo.push(server.stop)
    return server
  }
  const servers = {
    postgres: await started(startPostgres(given.databaseUrl)),
    tigerbeetle: await started(startTigerBeetle(given.tigerBeetleAddresses)),
  }
  // The client reads the settings of the app. Here they are these, whatever
  // the shell had
  process.env.TIGERBEETLE_ADDRESSES = servers.tigerbeetle.at
  process.env.TIGERBEETLE_CLUSTER_ID = CLUSTER_ID
  const { addresses, clusterId } = tigerBeetleSettings()
  if (
    addresses !== servers.tigerbeetle.at ||
    String(clusterId) !== CLUSTER_ID
  ) {
    throw new Error('Something read the settings of the app before this did')
  }
  await printMachine(servers, !given.databaseUrl || !given.tigerBeetleAddresses)

  const inPostgres = await openApp(servers.postgres, 'postgres')
  const inTigerBeetle = await openApp(servers.postgres, 'tigerbeetle')
  const alone = await openAlone(inTigerBeetle.db)
  const stores: Way[] = [
    { name: 'Postgres', post: inPostgres.post },
    { name: 'TigerBeetle', post: inTigerBeetle.post },
  ]
  const onItsOwn: Way[] = [{ name: 'TigerBeetle alone', post: alone.post }]

  const results = new Map<string, Measured[]>()
  const inRounds = async (
    title: string,
    work: (round: number, keep: Keep) => Promise<void>
  ) => {
    // Round 0 warms up the servers and Node, and is not kept
    for (let round = 0; round <= rounds; round += 1) {
      console.error(
        `${title}: ${round === 0 ? 'warming up' : `round ${round}`}`
      )
      await work(round, (key, measured) => {
        if (round > 0) results.set(key, [...(results.get(key) ?? []), measured])
      })
    }
  }
  const inTurns =
    (ways: readonly Way[]) => async (round: number, keep: Keep) => {
      for (const shape of shapes) {
        for (const atOnce of AT_ONCE) {
          // Another one goes first each time
          for (let turn = 0; turn < ways.length; turn += 1) {
            const { name, post } = ways[(round + turn) % ways.length]
            keep(
              `${shape} ${atOnce} ${name}`,
              await measure(seconds * 1_000, atOnce, (worker, n) =>
                post(journalAt(shape, round, atOnce, worker, n))
              )
            )
          }
        }
      }
    }

  // TigerBeetle leaves some of the work of a large request to the small ones
  // that come after it. So what writes most goes last, or the ledger of the
  // app would pay for it
  await inRounds('Both stores', inTurns(stores))
  await inRounds('TigerBeetle alone', inTurns(onItsOwn))
  await inRounds('TigerBeetle alone, in full requests', async (round, keep) => {
    for (const shape of shapes) {
      keep(`${shape} full`, await alone.postFull(shape, round))
    }
  })

  for (const shape of shapes) {
    printTable(SHAPES[shape].title, [
      ...AT_ONCE.flatMap((atOnce) =>
        [...stores, ...onItsOwn].map(({ name }) =>
          lineOf(
            String(atOnce),
            name,
            results.get(`${shape} ${atOnce} ${name}`)!
          )
        )
      ),
      lineOf(
        '1',
        `TigerBeetle alone, ${whole(FULL_REQUEST)} in a request`,
        results.get(`${shape} full`)!
      ),
    ])
  }
  console.log(
    `\njournals/s is the median of the rounds: ${rounds}, of ${seconds} s each, after one that is not counted.`
  )
  console.log(
    'TigerBeetle alone is the same transfers, with no Postgres, no guard and no request for the accounts.'
  )
  console.log(
    'Near 100% in Node busy, the number is the limit of this one process, and not of the ledger.'
  )
  console.log(
    'It does not say how either does with replicas on machines of their own, with a network in between, or with all that the app writes around a post.'
  )

  // A store that is fast and wrong would be no result
  for (const [name, { health }] of Object.entries({
    Postgres: inPostgres,
    TigerBeetle: inTigerBeetle,
  })) {
    if (!(await health()).ok) {
      throw new Error(`The balances in ${name} are not what its journals say`)
    }
  }
  console.log(
    'Afterwards the balances of both ledgers agreed with their journals.'
  )
}

process.once('SIGINT', () => {
  void undoAll().finally(() => process.exit(130))
})
main()
  .finally(undoAll)
  .catch((error) => {
    console.error(error instanceof EnvError ? error.message : error)
    process.exitCode = 1
  })
