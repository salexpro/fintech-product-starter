import { sql } from 'drizzle-orm'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Transfer as Leg } from 'tigerbeetle-node'
import { CreateTransferStatus } from 'tigerbeetle-node/dist/bindings.js'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { balanceDelta, PLATFORM_ACCOUNTS } from '~domain/ledger/accounts'
import { journalCode } from '~domain/ledger/codes'
import type { Journal } from '~domain/ledger/journal'
import { ConversionRefusedError } from '~server/conversions/errors'
import { withTx, type Tx } from '~server/db/client'
import { isIdempotencyKeyViolation } from '~server/db/errors'
import { ledgerJournals } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { setRouteRuntime } from '~server/http/runtime'
import { OrderRefusedError } from '~server/orders/errors'
import { createMockIssuer, issuerProvider } from '~server/providers/issuer'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'
import { heldBy } from '~test/setup/test-ledger'
import {
  createTigerBeetleDb,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'
import {
  hasEnded,
  idOf,
  journalsOf,
  KINDS,
  lockOf,
  NOW,
  request,
  rowOf,
  stepsFor,
  type Step,
  type Subject,
} from '~test/support/random-records'

import { tigerBeetleNamespace } from '../choice'
import {
  InsufficientFundsError,
  JournalNotNewError,
  LedgerAheadError,
} from '../errors'
import { health } from '../health'
import { closeLedger, tigerBeetle } from './client'
import { namespaceTag, uuidToInt } from './ids'
import { findAll } from './records'

// Random decisions about random records, and every second one goes wrong
// somewhere between the two databases. Then all is asked for again until it
// has ended, and the ledger has to be what the records say.
//
// A run is made again by its seed, which is in the name of the test:
//
//   CRASH_SEEDS=17 LEDGER_STORE=tigerbeetle pnpm test:integration crashes
//
// More of them: CRASH_SEEDS=1,2,3,4,5 and so on. What six workers do at once
// is not the same twice, whatever the seed.

setTigerBeetleStore()

const SEEDS = (process.env.CRASH_SEEDS ?? '1,2,3').split(',').map(Number)
const STEPS = 400

/** What can become of one run. Its chain is what it sends to TigerBeetle. */
const FAULTS = [
  /** The chain lands, and the transaction does not commit. */
  'commit lost',
  /** The chain lands, and Postgres ends the session. */
  'session ended',
  /** The run is lost before its chain leaves. */
  'chain cut',
  /** The run is lost, and its chain arrives some time later. */
  'chain late',
  /** The chain lands, and arrives a second time later. */
  'chain twice',
  /** All of it is done, and nobody hears of it. */
  'answer lost',
] as const
type Fault = (typeof FAULTS)[number]

class LostError extends Error {
  override name = 'LostError'
}

/** One run of a step, as the chain it sends finds out about it. */
interface Run {
  subject: Subject
  fault: Fault | null
  /** Which of its chains the fault is for. Most runs send one. */
  chain: number
  endSession: () => Promise<unknown>
}
const running = new AsyncLocalStorage<Run>()

/** The same numbers for the same seed, from 0 to 1 (mulberry32). */
function randomFrom(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let x = Math.imul(state ^ (state >>> 15), 1 | state)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32
  }
}

const nameOf = (journal: Pick<Journal, 'kind' | 'reference'>) =>
  `${uuidToInt(journal.reference)}|${journalCode(journal.kind)}`

describe.skipIf(!tigerBeetleInfo)('random crashes', () => {
  let t: TestDb
  const send = tigerBeetle.createTransfers
  /** Chains that are still on the way, and whose record they are about. */
  let late: { chain: Leg[]; subject: Subject }[] = []

  beforeAll(() => {
    vi.spyOn(tigerBeetle, 'createTransfers').mockImplementation(
      async (chain) => {
        const run = running.getStore()
        if (!run || run.chain-- !== 0) return send(chain)
        const { fault, subject } = run
        if (fault === 'chain cut') throw new LostError()
        if (fault === 'chain late' || fault === 'chain twice') {
          late.push({ chain, subject })
        }
        if (fault === 'chain late') throw new LostError()
        const answers = await send(chain)
        if (fault === 'session ended') await run.endSession()
        return answers
      }
    )
  })
  afterAll(() => {
    vi.restoreAllMocks()
    closeLedger()
  })
  beforeEach(async () => {
    late = []
    t = await createTigerBeetleDb({ poolMax: 20 })
    setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => NOW })
  })
  afterEach(async () => {
    issuerProvider.override(undefined)
    setRouteRuntime(undefined)
    await t.close()
  })

  it.each(
    SEEDS.flatMap((seed) => [
      { seed, workers: 1 },
      { seed, workers: 6 },
    ])
  )(
    'leave the ledger as the records say: seed $seed, $workers at once',
    async ({ seed, workers }) => {
      const random = randomFrom(seed)
      const pick = <T>(all: readonly T[]): T =>
        all[Math.floor(random() * all.length)]
      const customers: string[] = []
      for (let count = 0; count < 3; count += 1) {
        const { id } = await createTestCustomer(t)
        await fundTestCustomer(t, id, 3_000_00n)
        customers.push(id)
      }
      const funded = await holdings()
      const subjects: Subject[] = []
      const wrong: string[] = []
      /** Records the bank took back in a run that may have been lost. */
      const returning = new Set<Subject>()
      issuerProvider.override({
        ...createMockIssuer(),
        mint: async ({ conversionId }) => ({ ref: conversionId }),
        status: async (ref) => ({
          ref,
          status: subjects.find((subject) => idOf(subject) === ref)!.fails
            ? 'failed'
            : 'confirmed',
          reason: null,
        }),
      })

      function newSubject(): Subject {
        return {
          kind: pick(KINDS),
          customerId: pick(customers),
          key: crypto.randomUUID(),
          amount: BigInt(100 + Math.floor(random() * 900)) * 100n,
          quarters: 1 + Math.floor(random() * 4),
          told: 0,
          fails: random() < 0.3,
          log: [],
        }
      }

      /** Runs a step in a transaction, and says what came of it. */
      async function attempt(
        subject: Subject,
        name: string,
        step: Step,
        fault: Fault | null
      ) {
        let session = 0
        const run: Run = {
          subject,
          fault,
          chain: random() < 0.8 ? 0 : 1,
          endSession: () =>
            t.pool.query('SELECT pg_terminate_backend($1, 5000)', [session]),
        }
        const inTransaction = async (tx: Tx) => {
          const { rows } = await tx.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`
          )
          session = rows[0].pid
          await step(tx)
          if (fault === 'commit lost') throw new LostError()
        }
        const outcome = await running
          .run(run, () => withTx(t.db, inTransaction))
          .then(
            () => 'done',
            (error: Error) => {
              if (error instanceof LedgerAheadError) return 'ledger ahead'
              if (error instanceof LostError || fault === 'session ended') {
                return 'lost'
              }
              const isRefusal =
                // The return of a deposit that is spent, tried by a person
                error instanceof InsufficientFundsError ||
                error instanceof ApiProblem ||
                error instanceof OrderRefusedError ||
                error instanceof ConversionRefusedError
              const isKeyUsed =
                error instanceof JournalNotNewError ||
                isIdempotencyKeyViolation(error)
              if (isRefusal || isKeyUsed) return 'refused'
              wrong.push(`${subject.kind}, ${name}: ${error.stack}`)
              return error.message
            }
          )
        subject.log.push(`${name}${fault ? `, ${fault}` : ''}: ${outcome}`)
        return outcome
      }

      /** One decision about a record, whichever it is. False once it ended. */
      async function decide(subject: Subject, fault: Fault | null) {
        const row = await rowOf(t.db, subject)
        if (!row) {
          await attempt(subject, 'request', request(subject), fault)
          return true
        }
        const steps = Object.entries(stepsFor(subject, row))
        if (steps.length === 0) return false
        const [name, step] = pick(steps)
        if (name === 'send back') returning.add(subject)
        const label = `${row.state}, ${name}`
        const outcome = await attempt(subject, label, step, fault)
        // A person let it stand, though the bank took it back
        const stands = name === 'resolve: settled' && outcome === 'done'
        if (stands) returning.delete(subject)
        return true
      }

      const ended = async (subject: Subject) => {
        const row = await rowOf(t.db, subject)
        return row !== undefined && hasEnded(row, returning.has(subject))
      }

      /** Lets a chain arrive that was on the way. */
      async function arrive() {
        const [{ chain, subject }] = late.splice(
          Math.floor(random() * late.length),
          1
        )
        const isOver = await ended(subject)
        const answers = await send(chain)
        const landed = answers.every(
          ({ status }) => status === CreateTransferStatus.created
        )
        subject.log.push(`a late chain ${landed ? 'landed' : 'was refused'}`)
        if (landed && isOver) wrong.push(`landed late:${told(subject)}`)
      }

      const told = ({ kind, log }: Subject) => `\n${kind}: ${log.join('\n  ')}`

      // 1. Everything goes wrong half the time
      const work = async () => {
        for (let step = 0; step < STEPS / workers; step += 1) {
          if (random() < 0.15 || subjects.length < 8) {
            subjects.push(newSubject())
          }
          const subject = pick(subjects)
          if (random() < 0.4 && subject.told < subject.quarters) {
            subject.told += 1
          }
          await decide(subject, random() < 0.5 ? pick(FAULTS) : null)
          if (late.length > 0 && random() < 0.2) await arrive()
        }
      }
      await Promise.all(Array.from({ length: workers }, work))

      // 2. Nothing does, and all is asked for again until it has ended. But
      // one request in three that got no answer is never sent again
      for (const subject of subjects) {
        const isAnswered = (await rowOf(t.db, subject)) !== undefined
        if (!isAnswered && random() < 0.33) continue
        subject.told = subject.quarters
        for (let round = 0; !(await ended(subject)); round += 1) {
          // Some are refused for good: the customer does not have the money
          const isRefused = !(await rowOf(t.db, subject)) && round === 5
          if (isRefused) break
          if (round === 100 || !(await decide(subject, null))) {
            wrong.push(`never ended:${told(subject)}`)
            break
          }
        }
      }
      while (late.length > 0) await arrive()
      const log = subjects.map(told).join()
      for (const fault of FAULTS) expect(log).toContain(`, ${fault}: `)

      // 3. What is on one side is on the other, but for the lock of a request
      // that has no record
      const locks = new Map<string, Journal>()
      for (const subject of subjects) {
        const lock = lockOf(subject)
        if (lock && !(await rowOf(t.db, subject))) locks.set(nameOf(lock), lock)
      }
      const postgres = await inPostgres()
      const tigerbeetle = await inTigerBeetle()
      const orphans = [...tigerbeetle].filter((name) => !postgres.has(name))
      expect(wrong.join('\n')).toBe('')
      // With the story of the record, for one that is not
      const unknown = orphans.filter((name) => !locks.has(name))
      const reference = (subject: Subject) => `${uuidToInt(idOf(subject))}|`
      const stories = unknown.map((name) => [
        name,
        subjects.filter((one) => name.startsWith(reference(one))).map(told),
      ])
      expect(stories).toEqual([])
      expect([...postgres].filter((name) => !tigerbeetle.has(name))).toEqual([])

      // 4. Every balance is what the records and those locks come to
      const journals = orphans.map((name) => locks.get(name)!)
      for (const subject of subjects) {
        journals.push(...(await journalsOf(t.db, subject)))
      }
      expect(await holdings()).toEqual(bookOf(funded, journals))
      expect((await health(t.db)).ok).toBe(orphans.length === 0)
    },
    120_000
  )

  /** The journals of the register, by name. */
  const inPostgres = async () =>
    new Set((await t.db.select().from(ledgerJournals)).map(nameOf))

  /** The journals TigerBeetle holds, by name. A guard has no reference. */
  async function inTigerBeetle() {
    const legs = await findAll(
      tigerBeetle.queryTransfers,
      { user_data_64: namespaceTag(await tigerBeetleNamespace(t.db)) },
      1_000
    )
    return new Set(
      legs
        .filter((leg) => leg.user_data_128 !== 0n)
        .map((leg) => `${leg.user_data_128}|${leg.code}`)
    )
  }

  /** Every balance of everybody that is not zero, by name. */
  async function holdings(): Promise<Map<string, bigint>> {
    const held = [
      ...(await heldBy(t, 'platform')),
      ...(await heldBy(t, 'customer')),
    ]
    return new Map(
      held
        .filter(({ amount }) => amount !== 0n)
        .map(({ code, asset, bucket, amount }) => [
          `${code} ${asset} ${bucket}`,
          amount,
        ])
    )
  }

  /** The same, worked out from what was there first and the journals since. */
  function bookOf(first: ReadonlyMap<string, bigint>, journals: Journal[]) {
    const book = new Map(first)
    for (const entry of journals.flatMap(({ entries }) => entries)) {
      const name = `${entry.account} ${entry.asset} ${entry.bucket}`
      const platform = Object.values(PLATFORM_ACCOUNTS).find(
        ({ code }) => code === entry.account
      )
      const change = balanceDelta(entry, platform?.normalSide ?? 'credit')
      const amount = (book.get(name) ?? 0n) + change
      if (amount === 0n) book.delete(name)
      else book.set(name, amount)
    }
    return book
  }
})
