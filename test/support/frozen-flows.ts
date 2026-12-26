import { eq, ne, sql } from 'drizzle-orm'

import { customerAccountCode } from '~domain/ledger/accounts'
import { handlerPausedSwitch } from '~domain/outbox/events'
import {
  conversions,
  customers,
  orders,
  outboxEvents,
  systemSwitches,
  transfers,
  travelRuleRecords,
} from '~server/db/schema'
import { balances } from '~server/ledger/balances'
import { brokerProvider } from '~server/providers/broker'
import { createMockBroker } from '~server/providers/broker/mock'
import { custodyProvider } from '~server/providers/custody'
import { createMockCustody } from '~server/providers/custody/mock'
import { PROVIDER_ERROR_CODES, ProviderError } from '~server/providers/errors'
import { issuerProvider } from '~server/providers/issuer'
import { createMockIssuer } from '~server/providers/issuer/mock'
import { railsProvider } from '~server/providers/rails'
import { createMockRails } from '~server/providers/rails/mock'
import { runBackgroundWork } from '~server/work/run'
import type { TestDb } from '~test/setup/test-db'

import type { World } from './money-flows'

/**
 * What a test of a freeze needs around the flows of money-flows.ts: a line
 * to every provider that writes down each hand-over, and can be cut, and the
 * state of the account that anybody else could read at that moment.
 */

/** One call that hands something to a provider. */
export interface HandOver {
  what: 'deposit' | 'payout' | 'send' | 'order' | 'mint' | 'burn'
  key: string
  /**
   * Whether a freeze had committed when the call began or by the time it was
   * answered, read on another connection.
   */
  frozen: boolean
  /** Whether it was tried under this key before, whatever came of it. */
  repeated: boolean
}

/**
 * - `up`: the provider takes it and answers.
 * - `lost`: it takes it, and the answer never arrives.
 * - `down`: it is never reached.
 */
type Line = 'up' | 'lost' | 'down'

const outage = () =>
  new ProviderError({
    code: PROVIDER_ERROR_CODES.unavailable,
    retryable: true,
    provider: 'rails',
    message: 'No answer',
  })

/** A door that a call waits behind until the test opens it. */
function door() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

export type Lines = ReturnType<typeof watchLines>

/** Puts the watched providers in place. Call `off` at the end. */
export function watchLines(t: TestDb) {
  const tried = new Set<string>()
  const lines = {
    state: 'up' as Line,
    handOvers: [] as HandOver[],
    /** How long each call takes on its way, in milliseconds. */
    slowness: 0,
    /** Keeps the next call on its way until the test lets it through. */
    holdNext() {
      const reached = door()
      const through = door()
      held = { reached: reached.open, through: through.opened }
      return { reached: reached.opened, letThrough: through.open }
    },
    off() {
      railsProvider.override(undefined)
      custodyProvider.override(undefined)
      brokerProvider.override(undefined)
      issuerProvider.override(undefined)
    },
  }
  let held: { reached: () => void; through: Promise<void> } | null = null

  const isFrozen = async (customerId: string) => {
    const [customer] = await t.db
      .select({ status: customers.status })
      .from(customers)
      .where(eq(customers.id, customerId))
    return customer.status === 'restricted'
  }

  async function handOver<T>(
    what: HandOver['what'],
    key: string,
    customerId: string,
    call: () => Promise<T>
  ): Promise<T> {
    const entry = { what, key, frozen: await isFrozen(customerId) }
    const waits = held
    held = null
    waits?.reached()
    await waits?.through
    if (lines.slowness > 0) {
      await new Promise((later) => setTimeout(later, lines.slowness))
    }
    const { state } = lines
    const repeated = tried.has(key)
    tried.add(key)
    try {
      if (state === 'down') throw outage()
      const answer = await call()
      if (state === 'lost') throw outage()
      return answer
    } finally {
      lines.handOvers.push({
        ...entry,
        frozen: entry.frozen || (await isFrozen(customerId)),
        repeated,
      })
    }
  }

  const customerOf = async (
    table: typeof transfers | typeof orders | typeof conversions,
    id: string
  ) => {
    const [row] = await t.db
      .select({ customerId: table.customerId })
      .from(table)
      .where(eq(table.id, id))
    return row.customerId
  }

  const rails = createMockRails()
  railsProvider.override({
    ...rails,
    submitDeposit: async (input) =>
      handOver(
        'deposit',
        input.key,
        await customerOf(transfers, input.transferId),
        () => rails.submitDeposit(input)
      ),
    submitPayout: async (input) =>
      handOver(
        'payout',
        input.key,
        await customerOf(transfers, input.transferId),
        () => rails.submitPayout(input)
      ),
  })
  const custody = createMockCustody()
  custodyProvider.override({
    ...custody,
    send: async (input) =>
      handOver(
        'send',
        input.key,
        await customerOf(transfers, input.transferId),
        () => custody.send(input)
      ),
  })
  const broker = createMockBroker()
  brokerProvider.override({
    ...broker,
    placeOrder: async (input) =>
      handOver(
        'order',
        input.key,
        await customerOf(orders, input.orderId),
        () => broker.placeOrder(input)
      ),
  })
  const issuer = createMockIssuer()
  issuerProvider.override({
    ...issuer,
    mint: async (input) =>
      handOver(
        'mint',
        input.key,
        await customerOf(conversions, input.conversionId),
        () => issuer.mint(input)
      ),
    burn: async (input) =>
      handOver(
        'burn',
        input.key,
        await customerOf(conversions, input.conversionId),
        () => issuer.burn(input)
      ),
  })
  return lines
}

/** Stops one kind of event from running, or lets it run again. */
export async function pauseEvent(t: TestDb, type: string, isPaused: boolean) {
  const key = handlerPausedSwitch(type)
  await t.db
    .insert(systemSwitches)
    .values({ key, value: isPaused })
    .onConflictDoUpdate({
      target: systemSwitches.key,
      set: { value: isPaused },
    })
}

/** How many sessions of this database wait for a lock. */
export async function sessionsWaiting(t: TestDb) {
  const { rows } = await t.db.execute<{ waiting: number }>(sql`
    select count(distinct pid)::int as waiting from pg_locks
     where not granted
       and pid in (select pid from pg_stat_activity where datname = current_database())`)
  return rows[0].waiting
}

/** Until something waits for a lock in this database, or fails after a while. */
export async function untilSomeoneWaits(t: TestDb, atLeast = 1) {
  await untilTrue(
    async () => (await sessionsWaiting(t)) >= atLeast,
    'a transaction to wait for a lock'
  )
}

export async function untilTrue(
  isSo: () => Promise<boolean>,
  what: string,
  forMs = 10_000
) {
  const deadline = Date.now() + forMs
  while (!(await isSo())) {
    if (Date.now() > deadline) throw new Error(`Waited in vain for ${what}`)
    await new Promise((later) => setTimeout(later, 10))
  }
}

/** What a customer has, by asset and bucket, without what is empty. */
export async function moneyOf(t: TestDb, customerId: string) {
  const held = await balances(t.db, customerAccountCode(customerId))
  return Object.fromEntries(
    held
      .filter(({ amount }) => amount !== 0n)
      .map(({ asset, bucket, amount }) => [`${asset} ${bucket}`, amount])
  )
}

/** A record of any kind, with where it stands and why. */
export async function recordOf(t: TestDb, id: string) {
  const [transfer] = await t.db
    .select()
    .from(transfers)
    .where(eq(transfers.id, id))
  if (transfer) {
    const { customerId, state, failureReason: reason } = transfer
    return { type: 'transfer' as const, customerId, state, reason }
  }
  for (const [type, table] of [
    ['order', orders],
    ['conversion', conversions],
  ] as const) {
    const [row] = await t.db.select().from(table).where(eq(table.id, id))
    if (row) {
      const { customerId, state, reasonCode: reason } = row
      return { type, customerId, state, reason }
    }
  }
  throw new Error(`There is no record ${id}`)
}

/** Where the Travel Rule record of a send stands, or null when it has none. */
export async function travelRuleStateOf(t: TestDb, transferId: string) {
  const [record] = await t.db
    .select()
    .from(travelRuleRecords)
    .where(eq(travelRuleRecords.transferId, transferId))
  return record ?? null
}

/** Runs background work until nothing of it is left and `isThere`. */
export async function workUntil(
  world: World,
  isThere: () => Promise<boolean>,
  what: string
) {
  for (let round = 0; round < 60; round += 1) {
    if (await isThere()) return
    await world.work()
  }
  throw new Error(`Background work never got to ${what}`)
}

/**
 * One event at a time, as another instance of the app would run them beside
 * this one: a run that is held up has claimed nothing else.
 */
export const workBeside = (world: World) =>
  runBackgroundWork(world.t.db, {
    batchSize: 1,
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
    now: () => world.now,
  })

/** The events that have not run to their end. */
export async function eventsLeft(t: TestDb) {
  const rows = await t.db
    .select({
      type: outboxEvents.type,
      status: outboxEvents.status,
      aggregateId: outboxEvents.aggregateId,
    })
    .from(outboxEvents)
    .where(ne(outboxEvents.status, 'done'))
  return rows
}
