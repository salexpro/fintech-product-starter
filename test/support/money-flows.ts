import { eq, inArray, ne, sql } from 'drizzle-orm'

import type { HoldNote } from '~domain/compliance/holds'
import { formatDecimal } from '~domain/money/decimal'
import { priceBand } from '~domain/market/walk'
import { ORDER_POLLING_MAX_AGE_MS } from '~domain/orders/limits'
import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import { DEMO_BANK_RETURN_WINDOW_HOURS } from '~domain/transfers/schedule'
import { withTx } from '~server/db/client'
import {
  approvalRequests,
  conversions,
  ledgerJournals,
  orderFills,
  orders,
  outboxEvents,
  screeningHolds,
  transfers,
  travelRuleRecords,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import {
  brokerProvider,
  type BrokerOrder,
  type BrokerPort,
} from '~server/providers/broker'
import { PROVIDER_ERROR_CODES, ProviderError } from '~server/providers/errors'
import { addDestination } from '~server/transfers/destinations'
import { runBackgroundWork } from '~server/work/run'
import { createTestAuth } from '~test/setup/test-auth'
import {
  createTestCustomer,
  fundTestAcusd,
  fundTestCustomer,
  fundTestShares,
} from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'
import { heldBy } from '~test/setup/test-ledger'

import { POST as approveApproval } from '~app/api/ops/v1/approvals/[approvalId]/approve/route'
import { POST as rejectHold } from '~app/api/ops/v1/holds/[holdId]/reject/route'
import { POST as releaseHold } from '~app/api/ops/v1/holds/[holdId]/release/route'
import { POST as cancelOrderAtBroker } from '~app/api/ops/v1/orders/[orderId]/cancel-at-broker/route'
import { POST as requeueEvent } from '~app/api/ops/v1/outbox/events/[eventId]/requeue/route'
import { GET as getEvent } from '~app/api/ops/v1/outbox/events/[eventId]/route'
import { POST as resolveTransfer } from '~app/api/ops/v1/transfers/[transferId]/resolve/route'
import { POST as approveTravelRule } from '~app/api/ops/v1/travel-rule/[transferId]/approve/route'
import { POST as askTravelRuleAgain } from '~app/api/ops/v1/travel-rule/[transferId]/ask-again/route'
import { POST as rejectTravelRule } from '~app/api/ops/v1/travel-rule/[transferId]/reject/route'
import { POST as createConversion } from '~app/api/v1/conversions/route'
import { POST as createDeposit } from '~app/api/v1/deposits/route'
import { DELETE as removeDestination } from '~app/api/v1/destinations/[destinationId]/route'
import { POST as cancelOrder } from '~app/api/v1/orders/[orderId]/cancel/route'
import { POST as placeOrder } from '~app/api/v1/orders/route'
import { POST as createWithdrawal } from '~app/api/v1/withdrawals/route'

import { callRoute, signedIn, type Caller, type Route } from './route-caller'

/**
 * Every flow that moves money, from the request of a customer to its end,
 * as people and background work drive it: through the routes, with the real
 * outbox and sweepers, and every provider a mock. The amounts are those the
 * mocks know (docs/providers).
 *
 * Nobody here gives up. A request that got no answer is sent again under the
 * same key, and an event that failed runs again. So a test can let something
 * go wrong on the way, and look at where it all ends.
 */

/** A person of a flow. */
export interface Customer extends Caller {
  customerId: string
}

/** One request to a route. */
export interface Request {
  route: Route
  who: Caller
  params?: Record<string, string>
  body?: object
}

/** What somebody asks for, once the record of the flow is in a state. */
interface Move {
  when: string
  /** How long they wait first, in milliseconds. */
  after?: number
  ask: (
    world: World,
    id: string,
    customer: Customer
  ) => Request | Promise<Request>
}

export interface MoneyFlow {
  /** What the customer has when it begins. */
  has?: { cents?: bigint; acusdCents?: bigint; shares?: bigint }
  start: (world: World, customer: Customer) => Request | Promise<Request>
  then?: Move[]
  ends: string
  /** How much of an order the broker fills, in quarters. */
  quarters?: number
  /** Whether the broker refuses an order when it is handed over. */
  isRefused?: boolean
  /** Whether an end takes a second member of staff. */
  secondPerson?: boolean
}

/** Where a flow ended, in a form that is the same for every run of it. */
export interface FlowEnd {
  state: string
  /** What the customer holds, by asset and bucket. */
  customer: Record<string, bigint>
  /** What the flow changed on the accounts of the platform. */
  platform: Record<string, bigint>
  /** The kinds of journals about its record and the fills of it. */
  journals: string[]
}

const SHARE = 1_000_000n
/** A settled bank transfer is asked about for less than this. */
const BANK_WINDOW_MS = 2 * DEMO_BANK_RETURN_WINDOW_HOURS * 3_600_000
const PRICE = priceBand('NOVA').low
const bank = { fundingSourceId: 'fs_demo_checking' }

const deposit =
  (amount: string): MoneyFlow['start'] =>
  (_, who) => ({ route: createDeposit, who, body: { amount, ...bank } })

const withdraw =
  (amount: string): MoneyFlow['start'] =>
  (_, who) => ({ route: createWithdrawal, who, body: { amount, ...bank } })

/** Sends ACUSD to an address at a provider, or at one nobody knows. */
const send =
  (providerId: string | null, amount = '25.00'): MoneyFlow['start'] =>
  async (world, who) => {
    const destination = await withTx(world.t.db, (tx) =>
      addDestination(tx, {
        customerId: who.customerId,
        label: 'An address',
        address: `0x${crypto.randomUUID().replaceAll('-', '')}00000011`,
        details: {
          heldBy: 'provider',
          providerId,
          recipient: 'self',
          recipientName: null,
        },
        actor: { type: 'system' },
        now: world.now,
        coolOffHours: 0,
      })
    )
    return {
      route: createWithdrawal,
      who,
      body: { amount, destinationId: destination.id },
    }
  }

const convert =
  (direction: 'mint' | 'burn', amount: string): MoneyFlow['start'] =>
  (_, who) => ({ route: createConversion, who, body: { direction, amount } })

const fourShares =
  (side: 'buy' | 'sell'): MoneyFlow['start'] =>
  (_, who) => ({
    route: placeOrder,
    who,
    body: {
      symbol: 'NOVA',
      side,
      type: 'limit',
      quantity: '4',
      limitPrice: formatDecimal(PRICE, 4),
    },
  })

const cancel: Move['ask'] = (_, orderId, who) => ({
  route: cancelOrder,
  who,
  params: { orderId },
  body: {},
})

const resolve =
  (to: string, note: string): Move['ask'] =>
  async ({ t, staff }, transferId) => {
    const [{ version }] = await t.db
      .select()
      .from(transfers)
      .where(eq(transfers.id, transferId))
    return {
      route: resolveTransfer,
      who: staff,
      params: { transferId },
      body: { to, note, expectedVersion: version },
    }
  }

const approveRequest: Move['ask'] = async ({ t, colleague }, id) => {
  const [{ id: approvalId, version }] = await t.db
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.subjectId, id))
  return {
    route: approveApproval,
    who: colleague,
    params: { approvalId },
    body: { expectedVersion: version },
  }
}

const decideHold =
  (route: Route, note: HoldNote): Move['ask'] =>
  async ({ t, staff }, transferId) => {
    const [{ id: holdId, version }] = await t.db
      .select()
      .from(screeningHolds)
      .where(eq(screeningHolds.subjectId, transferId))
    return {
      route,
      who: staff,
      params: { holdId },
      body: { expectedVersion: version, note },
    }
  }

/** Decides the Travel Rule record of a send, which waits for a person. */
const decideRecord =
  (route: Route, note?: string): Move['ask'] =>
  async ({ t, staff }, transferId) => {
    const [{ version }] = await t.db
      .select()
      .from(travelRuleRecords)
      .where(eq(travelRuleRecords.transferId, transferId))
    return {
      route,
      who: staff,
      params: { transferId },
      body: { expectedVersion: version, ...(note && { note }) },
    }
  }

export const moneyFlows: Record<string, MoneyFlow> = {
  'a deposit': { start: deposit('40.00'), ends: 'settled' },
  'a deposit the bank refuses': { start: deposit('40.15'), ends: 'failed' },
  'a deposit the bank sends back at once': {
    start: deposit('40.13'),
    ends: 'returned',
  },
  'a deposit the bank sends back later': {
    start: deposit('40.14'),
    ends: 'returned',
  },
  'a deposit sent back once it is spent, which staff let stand': {
    start: deposit('40.14'),
    then: [
      {
        when: 'settled',
        ask: (world, _, who) => withdraw('40.00')(world, who),
      },
      {
        when: 'parked',
        // Until then the bank is asked again, and says it again
        after: BANK_WINDOW_MS,
        ask: resolve('settled', 'CONFIRMED_WITH_BANK'),
      },
    ],
    ends: 'settled',
  },
  'a deposit the bank never takes, which staff fail': {
    start: deposit('40.17'),
    then: [{ when: 'parked', ask: resolve('failed', 'CUSTOMER_REQUEST') }],
    ends: 'failed',
  },
  'a withdrawal': {
    has: { cents: 100_00n },
    start: withdraw('40.00'),
    ends: 'settled',
  },
  'a withdrawal the bank refuses': {
    has: { cents: 100_00n },
    start: withdraw('40.15'),
    ends: 'failed',
  },
  'a withdrawal the bank sends back later': {
    has: { cents: 100_00n },
    start: withdraw('40.14'),
    ends: 'returned',
  },
  'a withdrawal the bank sends back at once': {
    has: { cents: 100_00n },
    start: withdraw('40.13'),
    ends: 'returned',
  },
  'a parked withdrawal that staff fail': {
    has: { cents: 100_00n },
    start: withdraw('40.17'),
    then: [
      { when: 'parked', ask: resolve('failed', 'CONFIRMED_WITH_PROVIDER') },
    ],
    ends: 'failed',
  },
  'a parked withdrawal that two of staff settle': {
    has: { cents: 100_00n },
    secondPerson: true,
    start: withdraw('40.17'),
    then: [
      { when: 'parked', ask: resolve('settled', 'CONFIRMED_WITH_PROVIDER') },
      { when: 'parked', ask: approveRequest },
    ],
    ends: 'settled',
  },
  'a held withdrawal that staff release': {
    has: { cents: 100_00n },
    // The mock screening wants a person to look at 66 cents
    start: withdraw('40.66'),
    then: [
      { when: 'held', ask: decideHold(releaseHold, 'KNOWN_COUNTERPARTY') },
    ],
    ends: 'settled',
  },
  'a held withdrawal that staff reject': {
    has: { cents: 100_00n },
    start: withdraw('40.66'),
    then: [{ when: 'held', ask: decideHold(rejectHold, 'SUSPECTED_FRAUD') }],
    ends: 'rejected',
  },
  'a send': {
    has: { acusdCents: 100_00n },
    start: send('harbor_demo_exchange'),
    ends: 'settled',
  },
  'a send that fails on the network': {
    has: { acusdCents: 100_00n },
    start: send('harbor_demo_exchange', '25.13'),
    ends: 'failed',
  },
  'a send that staff try again, then approve': {
    has: { acusdCents: 100_00n },
    start: send('sable_demo_bank'),
    then: [
      { when: 'in review', ask: decideRecord(askTravelRuleAgain) },
      {
        when: 'in review',
        ask: decideRecord(approveTravelRule, 'DATA_SENT_ANOTHER_WAY'),
      },
    ],
    ends: 'settled',
  },
  'a send whose address the customer removes': {
    has: { acusdCents: 100_00n },
    start: send(null),
    then: [
      {
        when: 'in review',
        ask: async ({ t }, id, who) => {
          const [{ destinationId }] = await t.db
            .select()
            .from(transfers)
            .where(eq(transfers.id, id))
          return {
            route: removeDestination,
            who,
            params: { destinationId: destinationId! },
          }
        },
      },
    ],
    ends: 'failed',
  },
  'a send that staff reject': {
    has: { acusdCents: 100_00n },
    start: send(null),
    then: [
      {
        when: 'in review',
        ask: decideRecord(rejectTravelRule, 'CUSTOMER_REQUEST'),
      },
    ],
    ends: 'rejected',
  },
  'a buy that fills in four parts': {
    has: { cents: 10_000_00n },
    quarters: 4,
    start: fourShares('buy'),
    ends: 'filled',
  },
  'a buy the broker refuses': {
    has: { cents: 10_000_00n },
    isRefused: true,
    start: fourShares('buy'),
    ends: 'rejected',
  },
  'a buy that fills in part, which the customer cancels': {
    has: { cents: 10_000_00n },
    quarters: 1,
    start: fourShares('buy'),
    then: [{ when: 'partially_filled', ask: cancel }],
    ends: 'cancelled',
  },
  'a buy the broker says nothing about, which staff end': {
    has: { cents: 10_000_00n },
    quarters: 0,
    start: fourShares('buy'),
    then: [
      {
        when: 'submitted',
        after: ORDER_POLLING_MAX_AGE_MS,
        ask: async ({ t, staff }, orderId) => {
          const [{ version }] = await t.db
            .select()
            .from(orders)
            .where(eq(orders.id, orderId))
          return {
            route: cancelOrderAtBroker,
            who: staff,
            params: { orderId },
            body: { expectedVersion: version, note: 'BROKER_NO_FINAL_ANSWER' },
          }
        },
      },
    ],
    ends: 'cancelled',
  },
  'a sell that fills in part, which the customer cancels': {
    has: { shares: 4n * SHARE },
    quarters: 1,
    start: fourShares('sell'),
    then: [{ when: 'partially_filled', ask: cancel }],
    ends: 'cancelled',
  },
  'a mint': {
    has: { cents: 100_00n },
    start: convert('mint', '40.00'),
    ends: 'confirmed',
  },
  'a mint the issuer refuses': {
    has: { cents: 100_00n },
    start: convert('mint', '40.13'),
    ends: 'failed',
  },
  'a mint that fails on chain': {
    has: { cents: 100_00n },
    start: convert('mint', '40.66'),
    ends: 'failed',
  },
  'a burn': {
    has: { acusdCents: 100_00n },
    start: convert('burn', '40.00'),
    ends: 'confirmed',
  },
  'a burn that fails on chain': {
    has: { acusdCents: 100_00n },
    start: convert('burn', '40.66'),
    ends: 'failed',
  },
}

/**
 * A broker that has filled a quarter more each time it is asked, up to
 * `quarters`. So a run that comes again hears of more than the run before.
 */
function scriptedBroker({ quarters = 0, isRefused }: MoneyFlow): BrokerPort {
  const known = new Map<string, { asked: number; cancelled: boolean }>()
  const report = (ref: string): BrokerOrder => {
    const { asked, cancelled } = known.get(ref)!
    const filled = Math.min(asked, quarters)
    return {
      ref,
      status: cancelled
        ? 'cancelled'
        : filled === 4
          ? 'filled'
          : filled > 0
            ? 'partially_filled'
            : 'accepted',
      reason: null,
      fills: Array.from({ length: filled }, (_, index) => ({
        fillId: `${ref}-${index}`,
        quantity: SHARE,
        // Better than was asked for, so that a buy gives back a part of its lock
        price: PRICE - 100n,
        executedAt: new Date('2026-05-04T09:00:00.000Z'),
        settlesAt: new Date('2026-05-04T09:00:00.000Z'),
      })),
    }
  }
  return {
    placeOrder: async ({ orderId: ref }) => {
      if (isRefused) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.rejected,
          retryable: false,
          provider: 'broker',
          message: 'Refused',
        })
      }
      if (!known.has(ref)) known.set(ref, { asked: 0, cancelled: false })
      return { ref }
    },
    getOrder: async (ref) => {
      known.get(ref)!.asked += 1
      return report(ref)
    },
    // No flow here is frozen, so nobody asks for an order by its key
    findOrder: async () => null,
    cancelOrder: async ({ ref }) => {
      known.get(ref)!.cancelled = true
      return report(ref)
    },
  }
}

const sumsOf = (
  held: { code: string; asset: string; bucket: string; amount: bigint }[]
) =>
  new Map(
    held.map(({ code, asset, bucket, amount }) => [
      `${code} ${asset} ${bucket}`,
      amount,
    ])
  )

/** How often background work runs before a flow counts as stuck. */
const ROUNDS = 150

/**
 * A provider that stays down is asked some thirty times, and each time is like
 * the one before. So only so many of the first tries are played, and of the
 * last.
 */
const PLAYED_TRIES = 4

export type World = Awaited<ReturnType<typeof createWorld>>

/**
 * A database with staff in it, for flows to run on one after the other. It
 * sets the route runtime and the broker: call close() when done.
 */
export async function createWorld(t: TestDb) {
  const testAuth = createTestAuth(t)
  let now = new Date('2026-05-04T09:00:00.000Z')
  let secondApprovalFrom: string | null = null
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    // A fresh code is another matter, with tests of its own
    stepUpEnforcement: 'off',
    // And so is how long a deposit cannot leave: a flow here spends one
    depositHoldDays: 0,
    get secondApprovalFrom() {
      return secondApprovalFrom
    },
    now: () => now,
  })
  const world = {
    t,
    testAuth,
    staff: await signedIn(t, testAuth, ['ops_admin']),
    colleague: await signedIn(t, testAuth, ['ops_admin']),
    get now() {
      return now
    },
    /** What each request was answered, in the order they were sent. */
    answers: [] as { status: number; body: unknown }[],
    run,
    // The steps of a run, for a test that does something between them
    customerWith,
    ask,
    work,
    stateOf,
    /** Lets time go by, with no background work. */
    wait(ms: number) {
      now = new Date(now.getTime() + ms)
    },
    /** Whether what staff decide about money takes two of them, or from when. */
    secondPerson(isNeeded: boolean | string) {
      secondApprovalFrom =
        typeof isNeeded === 'string' ? isNeeded : isNeeded ? '0' : null
    },
    close() {
      brokerProvider.override(undefined)
      setRouteRuntime(undefined)
    },
  }

  async function customerWith({
    cents = 0n,
    acusdCents = 0n,
    shares = 0n,
  }: NonNullable<MoneyFlow['has']>): Promise<Customer> {
    const who = await signedIn(t, testAuth)
    const { id: customerId } = await createTestCustomer(t, { userId: who.id })
    // Never nothing: a bucket nobody used is left out of the balances
    await fundTestCustomer(t, customerId, cents + 1n)
    if (acusdCents > 0n) await fundTestAcusd(t, customerId, acusdCents)
    if (shares > 0n) await fundTestShares(t, customerId, shares)
    return { ...who, customerId }
  }

  /** Sends a request until it is answered, under one key as a client does. */
  async function ask({ route, who, params, body }: Request) {
    const key = crypto.randomUUID()
    for (let tries = 0; tries < 20; tries += 1) {
      const response = await callRoute(route, who, { params, body, key })
      const answer = { status: response.status, body: await response.json() }
      world.answers.push(answer)
      if (response.ok) return answer.body as Record<string, { id: string }>
      if (response.status < 500) {
        throw new Error(`Refused: ${JSON.stringify(answer)}`)
      }
      await new Promise((again) => setTimeout(again, tries * 100))
    }
    throw new Error(`No answer: ${JSON.stringify(world.answers.at(-1))}`)
  }

  async function stateOf(id: string): Promise<string> {
    for (const table of [transfers, orders, conversions]) {
      const [row] = await t.db
        .select({ state: table.state })
        .from(table)
        .where(eq(table.id, id))
      if (!row) continue
      if (row.state !== 'exchanging') return row.state
      const [record] = await t.db
        .select({ state: travelRuleRecords.state })
        .from(travelRuleRecords)
        .where(eq(travelRuleRecords.transferId, id))
      return record.state === 'in_review' ? 'in review' : row.state
    }
    throw new Error(`There is no record ${id}`)
  }

  /** One run of background work, ten seconds later. */
  async function work() {
    now = new Date(now.getTime() + 10_000)
    await runBackgroundWork(t.db, {
      budgetMs: 20_000,
      workerId: `test:${crypto.randomUUID()}`,
      now: () => now,
    })
    // An event that failed waits by the clock of the database
    const { attempts } = outboxEvents
    const lastOnes = DEFAULT_MAX_ATTEMPTS - PLAYED_TRIES
    await t.db
      .update(outboxEvents)
      .set({
        nextAttemptAt: sql`now()`,
        attempts: sql`CASE WHEN ${attempts} < ${PLAYED_TRIES} THEN ${attempts} ELSE greatest(${attempts}, ${lastOnes}) END`,
      })
      .where(eq(outboxEvents.status, 'pending'))
  }

  /** The events that are left to run, and those that died. */
  const unfinished = () =>
    t.db.select().from(outboxEvents).where(ne(outboxEvents.status, 'done'))

  /** Puts a dead event back, as staff do once its cause has passed. */
  async function requeue(eventId: string) {
    const params = { eventId }
    const event = await callRoute(getEvent, world.staff, { params })
    const { version } = (await event.json()) as { version: number }
    await ask({
      route: requeueEvent,
      who: world.staff,
      params,
      body: { expectedVersion: version, note: 'CAUSE_PASSED' },
    })
  }

  /**
   * Runs a flow to its end. `begin` is called once the customer is there, so
   * that a test does not count what it takes to set one up.
   */
  async function run(
    flow: MoneyFlow,
    begin: () => void = () => {}
  ): Promise<FlowEnd> {
    world.secondPerson(flow.secondPerson ?? false)
    brokerProvider.override(scriptedBroker(flow))
    const customer = await customerWith(flow.has ?? {})
    const before = sumsOf(await heldBy(t, 'platform'))
    begin()

    const made = await ask(await flow.start(world, customer))
    const { id } = made.transfer ?? made.order ?? made.conversion
    const moves = [...(flow.then ?? [])]
    for (let round = 0; ; round += 1) {
      await work()
      const state = await stateOf(id)
      const left = await unfinished()
      const [move] = moves
      if (move?.when === state) {
        moves.shift()
        now = new Date(now.getTime() + (move.after ?? 0))
        await ask(await move.ask(world, id, customer))
        continue
      }
      for (const { eventId, status } of left) {
        if (status === 'dead') await requeue(eventId)
      }
      if (moves.length === 0 && left.length === 0) {
        if (state === flow.ends) break
        if (state === 'parked') {
          // The provider refused a hand-over that came again, and nobody can
          // tell from that whether it took the first (mayBeAtProvider)
          const fail = resolve('failed', 'CONFIRMED_WITH_PROVIDER')
          await ask(await fail(world, id, customer))
        }
      }
      if (round === ROUNDS) {
        throw new Error(
          `Still ${state} and not ${flow.ends}, with ${left.length} events left: ${left.map(({ type, status, lastError }) => `${type} ${status} ${lastError}`).join('; ')}`
        )
      }
    }

    // The next flow is not to find events of this one
    now = new Date(now.getTime() + BANK_WINDOW_MS)
    await work()
    await work()

    const mine = sumsOf(await heldBy(t, 'customer'))
    const after = sumsOf(await heldBy(t, 'platform'))
    const fills = await t.db
      .select({ id: orderFills.id })
      .from(orderFills)
      .where(eq(orderFills.orderId, id))
    const journals = await t.db
      .select({ kind: ledgerJournals.kind })
      .from(ledgerJournals)
      .where(
        inArray(ledgerJournals.reference, [id, ...fills.map((fill) => fill.id)])
      )
    const own = `cust:${customer.customerId} `
    return {
      state: await stateOf(id),
      customer: Object.fromEntries(
        [...mine]
          .filter(([key]) => key.startsWith(own))
          .map(([key, amount]) => [key.slice(own.length), amount])
      ),
      platform: Object.fromEntries(
        [...after]
          .map(([key, amount]) => [key, amount - (before.get(key) ?? 0n)])
          .filter(([, change]) => change !== 0n)
      ),
      journals: journals.map(({ kind }) => kind).toSorted(),
    }
  }

  return world
}
