import { isNull, sql } from 'drizzle-orm'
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
import { ledgerDifferences, ledgerJournals } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { setRouteRuntime } from '~server/http/runtime'
import { OrderRefusedError } from '~server/orders/errors'
import { brokerProvider, createMockBroker } from '~server/providers/broker'
import { PROVIDER_ERROR_CODES, ProviderError } from '~server/providers/errors'
import { createMockIssuer, issuerProvider } from '~server/providers/issuer'
import { railsProvider } from '~server/providers/rails'
import { createMockRails } from '~server/providers/rails/mock'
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
  isRefused,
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
import { giveBackLocks, orphanedLocks, sweep } from './sweeper'

// Random decisions about random records, with the sweeper at work between them,
// and every second one goes wrong somewhere between the two databases. Then all
// is asked for again until it has ended, but for some requests that nobody sends
// again, and the ledger has to be what the records say.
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
  /** Null for a run of the sweeper. */
  subject: Subject | null
  fault: Fault | null
  /** Which of its chains the fault is for. Most runs send one. */
  chain: number
  /** What becomes of the run once that chain has landed. */
  landed: () => Promise<unknown>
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
  let late: { chain: Leg[]; subject: Subject | null }[] = []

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
        await run.landed()
        return answers
      }
    )
  })
  afterAll(() => {
    vi.restoreAllMocks()
    closeLedger()
  })
  beforeEach(async () => {
    // The sweeper logs what it could not give back, as it should
    vi.spyOn(console, 'error').mockImplementation(() => {})
    late = []
    t = await createTigerBeetleDb({ poolMax: 20 })
    setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => NOW })
  })
  afterEach(async () => {
    issuerProvider.override(undefined)
    brokerProvider.override(undefined)
    railsProvider.override(undefined)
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
      /**
       * What the providers have. They keep what they took, and may take what
       * they refused before when it comes again under the same key.
       */
      const taken = new Set<string>()
      const handTo = async (id: string) => {
        // What an earlier run sent may arrive at this very moment
        const its = late.findIndex(
          (one) => one.subject && idOf(one.subject) === id
        )
        if (its !== -1 && random() < 0.5) await arrive(its)
        if (!taken.has(id) && random() < 0.5) {
          throw new ProviderError({
            code: PROVIDER_ERROR_CODES.rejected,
            retryable: false,
            message: 'Refused',
          })
        }
        taken.add(id)
        return id
      }
      const toBank = async ({ transferId }: { transferId: string }) => ({
        reference: await handTo(transferId),
      })
      railsProvider.override({
        ...createMockRails(),
        submitDeposit: toBank,
        submitPayout: toBank,
      })
      brokerProvider.override({
        ...createMockBroker(),
        placeOrder: async ({ orderId }) => ({ ref: await handTo(orderId) }),
      })
      issuerProvider.override({
        ...createMockIssuer(),
        mint: async ({ conversionId }) => ({ ref: await handTo(conversionId) }),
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
          asksOnce: random() < 0.4,
          tries: [],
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
          landed: async () =>
            fault === 'session ended' &&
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
              if (isKeyUsed) return 'key used'
              if (isRefusal) return 'refused'
              wrong.push(`${subject.kind}, ${name}: ${error.stack}`)
              return error.message
            }
          )
        subject.log.push(`${name}${fault ? `, ${fault}` : ''}: ${outcome}`)
        return outcome
      }

      /** Whether no answer to its request is the end of it for the customer. */
      const hasGivenUp = ({ asksOnce, log }: Subject) =>
        asksOnce && log.length > 0

      /** The request of a customer, and once more when its answer is lost. */
      async function ask(subject: Subject, fault: Fault | null) {
        const send = (which: Fault | null) =>
          attempt(subject, 'request', request(subject), which)
        const outcome = await send(fault)
        // It has a record then, or the sweeper has given its lock back. One that
        // is only in TigerBeetle was its own to take over
        if (outcome === 'key used' && !(await isKnown(subject))) {
          wrong.push(`did not take over its lock:${told(subject)}`)
        }
        if (outcome !== 'done' || fault !== 'answer lost') return
        if ((await send(null)) !== 'key used') {
          wrong.push(`the same request made two:${told(subject)}`)
        }
      }

      /** One decision about a record, whichever it is. False once it ended. */
      async function decide(subject: Subject, fault: Fault | null) {
        const row = await rowOf(t.db, subject)
        if (!row) {
          if (!hasGivenUp(subject)) await ask(subject, fault)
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
        if (outcome === 'done' && fault === 'answer lost') {
          const decided = await rowOf(t.db, subject)
          await attempt(subject, `${label} again`, step, null)
          // With others at work, one of them may have changed it by now
          if (workers === 1) {
            expect(await rowOf(t.db, subject), told(subject)).toEqual(decided)
          }
        }
        return true
      }

      /**
       * A run of background work that gives back what nobody asks for again.
       * It has a clock of its own, on which every chain is old enough.
       */
      const sweepOnce = (fault: Fault | null = null) =>
        running.run(
          {
            subject: null,
            fault,
            chain: 0,
            landed: async () => {
              if (fault === 'commit lost' || fault === 'session ended') {
                throw new LostError()
              }
            },
          },
          () => sweep(t.db, { now: later(), budgetMs: 20_000 })
        )
      const later = () => new Date(Date.now() + 120_000)

      const ended = async (subject: Subject) => {
        const row = await rowOf(t.db, subject)
        return row !== undefined && hasEnded(row, returning.has(subject))
      }

      /** Lets a chain arrive that was on the way. */
      async function arrive(which = Math.floor(random() * late.length)) {
        const [{ chain, subject }] = late.splice(which, 1)
        const isOver = subject !== null && (await ended(subject))
        const answers = await send(chain)
        const landed = answers.every(
          ({ status }) => status === CreateTransferStatus.created
        )
        subject?.log.push(`a late chain ${landed ? 'landed' : 'was refused'}`)
        if (landed && isOver) wrong.push(`landed late:${told(subject!)}`)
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
          if (random() < 0.1) {
            await sweepOnce(random() < 0.5 ? pick(FAULTS) : null)
          }
          if (late.length > 0 && random() < 0.2) await arrive()
        }
      }
      await Promise.all(Array.from({ length: workers }, work))

      // 2. Nothing does, and all is asked for again until it has ended, but for
      // the requests whose customers gave up
      for (const subject of subjects) {
        if (!(await rowOf(t.db, subject)) && hasGivenUp(subject)) continue
        subject.told = subject.quarters
        for (let round = 0; !(await ended(subject)); round += 1) {
          // Some are refused for good: the customer does not have the money, or
          // the sweeper gave the lock back
          if (round === 5 && !(await rowOf(t.db, subject))) break
          if (round === 100 || !(await decide(subject, null))) {
            wrong.push(`never ended:${told(subject)}`)
            break
          }
        }
      }
      while (late.length > 0) await arrive()
      const log = subjects.map(told).join()
      for (const fault of FAULTS) expect(log).toContain(`, ${fault}: `)

      // 3. The sweeper gives back every lock that has no record
      await sweepOnce()
      // More of them at once than it dares to give back alone
      await giveBackLocks(t.db, later(), undefined, 1_000)
      expect(wrong.join('\n')).toBe('')
      expect(await sweepOnce()).toEqual({ handled: 0, stuck: 0 })
      expect(await orphanedLocks(t.db, 1)).toEqual([])
      const open = isNull(ledgerDifferences.endedAt)
      expect(await t.db.select().from(ledgerDifferences).where(open)).toEqual(
        []
      )

      // 4. What is on one side is on the other, with the story of a record
      // for which it is not
      const postgres = await inPostgres()
      const tigerbeetle = await inTigerBeetle()
      const unknown = [...tigerbeetle].filter((name) => !postgres.has(name))
      const reference = (subject: Subject) => `${uuidToInt(idOf(subject))}|`
      const stories = unknown.map((name) => [
        name,
        subjects.filter((one) => name.startsWith(reference(one))).map(told),
      ])
      expect(stories).toEqual([])
      expect([...postgres].filter((name) => !tigerbeetle.has(name))).toEqual([])

      // 5. Every balance is what the records come to, and what a provider
      // refused it does not have
      const journals: Journal[] = []
      for (const subject of subjects) {
        journals.push(...(await journalsOf(t.db, subject)))
        if ((await isRefused(t.db, subject)) && taken.has(idOf(subject))) {
          wrong.push(`given back, and at the provider:${told(subject)}`)
        }
      }
      expect(wrong.join('\n')).toBe('')
      expect(await holdings()).toEqual(bookOf(funded, journals))
      expect(await health(t.db)).toMatchObject({ ok: true })
    },
    120_000
  )

  /** The journals of the register, by name. */
  const inPostgres = async () =>
    new Set((await t.db.select().from(ledgerJournals)).map(nameOf))

  /** Whether Postgres has the record of a request, or the lock it took. */
  async function isKnown(subject: Subject) {
    if (await rowOf(t.db, subject)) return true
    const lock = lockOf(subject)
    return lock !== null && (await inPostgres()).has(nameOf(lock))
  }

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
