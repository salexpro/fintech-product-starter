import { and, eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import type { FreezeEffect } from '~domain/customers/under-way'
import { priceBand } from '~domain/market/walk'
import { formatDecimal } from '~domain/money/decimal'
import { PROVIDER_DEADLINE_MS } from '~domain/providers/kinds'
import { TRANSFER_EVENTS } from '~domain/transfers/events'
import { CONVERSION_EVENTS } from '~server/conversions/events'
import { withTx } from '~server/db/client'
import {
  approvalRequests,
  customers,
  orderFills,
  screeningHolds,
  stateTransitions,
  transfers,
} from '~server/db/schema'
import { ORDER_EVENTS } from '~server/orders/events'
import { brokerProvider, type BrokerPort } from '~server/providers/broker'
import { transferDetail, transferPageView } from '~server/transfers/read'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  eventsLeft,
  moneyOf,
  pauseEvent,
  recordOf,
  sessionsWaiting,
  travelRuleStateOf,
  untilSomeoneWaits,
  untilTrue,
  watchLines,
  workBeside,
  workUntil,
  type HandOver,
  type Lines,
} from '~test/support/frozen-flows'
import {
  createWorld,
  moneyFlows,
  type Customer,
  type MoneyFlow,
  type World,
} from '~test/support/money-flows'
import { doneOrWaitingOnLock } from '~test/support/lock-wait'
import { callRoute } from '~test/support/route-caller'

import { POST as approveApproval } from '~app/api/ops/v1/approvals/[approvalId]/approve/route'
import { POST as freezeCustomer } from '~app/api/ops/v1/customers/[customerId]/freeze/route'
import { GET as getOpsCustomer } from '~app/api/ops/v1/customers/[customerId]/route'
import { POST as unfreezeCustomer } from '~app/api/ops/v1/customers/[customerId]/unfreeze/route'
import { POST as releaseHold } from '~app/api/ops/v1/holds/[holdId]/release/route'
import { POST as resolveTransfer } from '~app/api/ops/v1/transfers/[transferId]/resolve/route'
import { POST as approveTravelRule } from '~app/api/ops/v1/travel-rule/[transferId]/approve/route'
import { POST as askTravelRuleAgain } from '~app/api/ops/v1/travel-rule/[transferId]/ask-again/route'
import { POST as placeOrder } from '~app/api/v1/orders/route'

// The promise of a freeze: once it has committed, nothing is handed to a
// bank, a custodian, the broker or the issuer for that account any more.
//
// Everything a customer can have under way is taken to every step it can be
// at, through the routes and with the real background work, and frozen
// there. The providers are the mocks, behind a line that writes down each
// hand-over with the state of the account that anybody else could read at
// that moment. afterEach looks at all of them.

let t: TestDb
let world: World
let lines: Lines

beforeAll(async () => {
  t = await createTestDb({ poolMax: 40 })
  world = await createWorld(t)
})

afterAll(async () => {
  world.close()
  await t.close()
})

beforeEach(() => {
  lines = watchLines(t)
})

afterEach(async () => {
  lines.off()
  world.secondPerson(false)
  for (const type of PAUSED) await pauseEvent(t, type, false)
  expect(brokenPromises()).toEqual([])
})

/**
 * A deposit that was tried before the freeze. The bank may have it, so it is
 * asked for again under the same key, and the money comes in.
 */
const isSecondTryOfDeposit = ({ what, repeated }: HandOver) =>
  what === 'deposit' && repeated

/** The hand-overs of an account that was frozen, but for those. */
const brokenPromises = () =>
  lines.handOvers.filter(
    (handOver) => handOver.frozen && !isSecondTryOfDeposit(handOver)
  )

const PAUSED = [
  TRANSFER_EVENTS.created,
  TRANSFER_EVENTS.cleared,
  TRANSFER_EVENTS.travel_rule_due,
  ORDER_EVENTS.created,
  CONVERSION_EVENTS.created,
]

/** Something of a customer under way, as a test sees it. */
interface Asked {
  id: string
  who: Customer
}

/** Has a customer ask for something. */
async function ask(
  has: MoneyFlow['has'],
  start: MoneyFlow['start']
): Promise<Asked & { before: Record<string, bigint> }> {
  const who = await world.customerWith(has ?? {})
  const before = await moneyOf(t, who.customerId)
  const made = await world.ask(await start(world, who))
  const { id } = made.transfer ?? made.order ?? made.conversion
  return { id, who, before }
}

const versionOf = async (customerId: string) => {
  const [customer] = await t.db
    .select()
    .from(customers)
    .where(eq(customers.id, customerId))
  return customer.version
}

interface FreezeOutcome {
  effect: FreezeEffect
  note: string
  inForce: boolean
}
type UnderWay = Record<
  'transfers' | 'orders' | 'conversions',
  ({ freeze: FreezeOutcome } & Record<string, { id: string }>)[]
>

/** What an answer says of one record under way, or undefined. */
const outcomeIn = (underWay: UnderWay, id: string) =>
  [...underWay.transfers, ...underWay.orders, ...underWay.conversions].find(
    ({ transfer, order, conversion }) =>
      (transfer ?? order ?? conversion).id === id
  )?.freeze

async function freeze({ customerId }: { customerId: string }) {
  const response = await callRoute(freezeCustomer, world.staff, {
    params: { customerId },
    body: {
      expectedVersion: await versionOf(customerId),
      reason: 'TAKEOVER_REPORTED',
    },
  })
  const body = (await response.json()) as { underWay: UnderWay }
  expect(response.status, JSON.stringify(body)).toBe(200)
  return body
}

/** One admin asks, and another one approves. */
async function letGoOn({ customerId }: { customerId: string }) {
  await world.ask({
    route: unfreezeCustomer,
    who: world.staff,
    params: { customerId },
    body: {
      expectedVersion: await versionOf(customerId),
      reason: 'CUSTOMER_IDENTIFIED',
    },
  })
  await approveFor(customerId)
}

async function approveFor(subjectId: string) {
  const requests = await t.db
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.subjectId, subjectId))
  const { id, version } = requests.find(({ state }) => state === 'pending')!
  await world.ask({
    route: approveApproval,
    who: world.colleague,
    params: { approvalId: id },
    body: { expectedVersion: version },
  })
}

async function page(customerId: string) {
  const response = await callRoute(getOpsCustomer, world.staff, {
    params: { customerId },
  })
  expect(response.status).toBe(200)
  return (await response.json()) as { underWay: UnderWay }
}

/** Staff release the hold of a withdrawal. */
async function release({ id }: Asked) {
  const [hold] = await t.db
    .select()
    .from(screeningHolds)
    .where(eq(screeningHolds.subjectId, id))
  await world.ask({
    route: releaseHold,
    who: world.staff,
    params: { holdId: hold.id },
    body: { expectedVersion: hold.version, note: 'FALSE_MATCH' },
  })
}

/** Staff approve the Travel Rule record of a send. */
async function approveRecord({ id }: Asked) {
  const record = (await travelRuleStateOf(t, id))!
  await world.ask({
    route: approveTravelRule,
    who: world.staff,
    params: { transferId: id },
    body: { expectedVersion: record.version, note: 'DATA_SENT_ANOTHER_WAY' },
  })
}

/** Staff ask again about the Travel Rule record of a send. */
async function askAgain({ id }: Asked) {
  const record = (await travelRuleStateOf(t, id))!
  await world.ask({
    route: askTravelRuleAgain,
    who: world.staff,
    params: { transferId: id },
    body: { expectedVersion: record.version },
  })
}

/** Staff send a parked payout on. */
async function sendOn({ id }: Asked) {
  const [transfer] = await t.db
    .select()
    .from(transfers)
    .where(eq(transfers.id, id))
  await world.ask({
    route: resolveTransfer,
    who: world.staff,
    params: { transferId: id },
    body: {
      to: transfer.parkedFrom,
      note: 'CUSTOMER_PAYABLE_AGAIN',
      expectedVersion: transfer.version,
    },
  })
}

/** Keeps everybody else from writing to a table while `work` runs. */
async function whileLocked<T>(table: string, work: () => Promise<T>) {
  const client = await t.pool.connect()
  try {
    await client.query('begin')
    await client.query(`lock table ${table} in share mode`)
    return await work()
  } finally {
    await client.query('commit')
    client.release()
  }
}

/** The moves of a transfer to where it waits for a person. */
const parksOf = (transferId: string) =>
  t.db
    .select()
    .from(stateTransitions)
    .where(
      and(
        eq(stateTransitions.aggregateId, transferId),
        eq(stateTransitions.toState, 'parked')
      )
    )

const has = {
  dollars: { cents: 100_00n },
  acusd: { acusdCents: 100_00n },
  trader: { cents: 10_000_00n },
}

const start = (flow: string) => moneyFlows[flow].start

/** Buys a share at a price the market never comes down to. */
const buyThatWaits: MoneyFlow['start'] = (_, who) => ({
  route: placeOrder,
  who,
  body: {
    symbol: 'NOVA',
    side: 'buy',
    type: 'limit',
    quantity: '1',
    limitPrice: formatDecimal(priceBand('NOVA').low - 1n, 4),
  },
})

const until = (state: string) => async (asked: Asked) =>
  workUntil(
    world,
    async () => (await recordOf(t, asked.id)).state === state,
    state
  )

/** Runs background work once with a kind of event held back. */
const stopBefore = (type: string) => async () => {
  await pauseEvent(t, type, true)
  await world.work()
}

/** One try of the hand-over that the provider takes and never answers. */
const answerLost = async () => {
  lines.state = 'lost'
  await world.work()
  lines.state = 'up'
}

/** One try that never reaches the provider. */
const notReached = async () => {
  lines.state = 'down'
  await world.work()
  lines.state = 'up'
}

/** Every try of a payout fails, and it waits for a person. */
const givenUp = async (asked: Asked) => {
  lines.state = 'down'
  await until('parked')(asked)
  lines.state = 'up'
}

interface Step {
  name: string
  has: MoneyFlow['has']
  asks: MoneyFlow['start']
  /** Takes it to the step, once it was asked for. */
  gets?: (asked: Asked) => Promise<void>
  /** Where it stands when the account is frozen. */
  at: string
  /** What the page and the freeze say of it. */
  effect: FreezeEffect
  /** What staff do about it after the freeze. */
  then?: (asked: Asked) => Promise<void>
  /** Where it ends. */
  ends: string
  reason: string | null
  /**
   * What the customer has at the end: everything again, everything with a
   * part of it still set aside, or something else.
   */
  money: 'back' | 'set aside' | 'moved'
}

const stopped = {
  ends: 'parked',
  reason: 'CUSTOMER_NOT_PAYABLE',
  money: 'set aside',
} as const

/**
 * A send that has not told the other provider who the customer is, and does
 * not. Its record waits for a person, and nobody can approve it.
 */
const notTold = {
  ends: 'exchanging',
  reason: null,
  money: 'set aside',
} as const

const withdrawal = { has: has.dollars, asks: start('a withdrawal') }
const send = { has: has.acusd, asks: start('a send') }
/** The mock screening wants a person to look at 66 cents. */
const heldSend: MoneyFlow['start'] = async (...args) => {
  const request = await send.asks(...args)
  return { ...request, body: { ...request.body, amount: '25.66' } }
}
const order = { has: has.trader, asks: buyThatWaits }
const mint = { has: has.dollars, asks: start('a mint') }
const deposit = { has: {}, asks: start('a deposit') }

const STEPS: Step[] = [
  {
    name: 'a withdrawal that was just asked for',
    ...withdrawal,
    at: 'created',
    effect: 'stops',
    ...stopped,
  },
  {
    name: 'a held withdrawal that staff release after the freeze',
    has: has.dollars,
    asks: start('a held withdrawal that staff release'),
    gets: until('held'),
    at: 'held',
    effect: 'stops',
    then: release,
    ...stopped,
  },
  {
    name: 'a cleared withdrawal that has not gone to the bank',
    ...withdrawal,
    gets: stopBefore(TRANSFER_EVENTS.cleared),
    at: 'submitting',
    effect: 'stops',
    ...stopped,
  },
  {
    name: 'a withdrawal the bank could not be reached for',
    ...withdrawal,
    gets: notReached,
    at: 'submitting',
    effect: 'unknown',
    ...stopped,
  },
  {
    name: 'a withdrawal the bank took without an answer',
    ...withdrawal,
    gets: answerLost,
    at: 'submitting',
    effect: 'unknown',
    ...stopped,
  },
  {
    name: 'a parked withdrawal that waits for a person',
    ...withdrawal,
    gets: givenUp,
    at: 'parked',
    effect: 'unknown',
    ends: 'parked',
    reason: 'PROVIDER_RETRIES_EXHAUSTED',
    money: 'set aside',
  },
  {
    name: 'a withdrawal the bank has',
    ...withdrawal,
    gets: until('submitted'),
    at: 'submitted',
    effect: 'left',
    ends: 'settled',
    reason: null,
    money: 'moved',
  },
  {
    name: 'a send that was just asked for',
    ...send,
    at: 'created',
    effect: 'stops',
    ...notTold,
  },
  {
    name: 'a send whose details have not gone out',
    ...send,
    gets: stopBefore(TRANSFER_EVENTS.travel_rule_due),
    at: 'exchanging',
    effect: 'stops',
    ...notTold,
  },
  {
    name: 'a held send that staff release after the freeze',
    has: has.acusd,
    asks: heldSend,
    gets: until('held'),
    at: 'held',
    effect: 'stops',
    then: release,
    ...notTold,
  },
  {
    name: 'a send that waits for the answer of the other provider',
    ...send,
    gets: async ({ id }) =>
      workUntil(
        world,
        async () => (await travelRuleStateOf(t, id))?.state === 'sent',
        'the message to the other provider'
      ),
    at: 'exchanging',
    effect: 'stops',
    ...stopped,
  },
  {
    name: 'a send whose record staff approve after the freeze',
    has: has.acusd,
    asks: start('a send that staff try again, then approve'),
    gets: async ({ id }) =>
      workUntil(
        world,
        async () => (await travelRuleStateOf(t, id))?.state === 'in_review',
        'a review of the record'
      ),
    at: 'exchanging',
    effect: 'stops',
    then: approveRecord,
    ...stopped,
  },
  {
    name: 'a send that has not gone to the custodian',
    ...send,
    gets: async (asked) => {
      await pauseEvent(t, TRANSFER_EVENTS.cleared, true)
      await until('submitting')(asked)
    },
    at: 'submitting',
    effect: 'stops',
    ...stopped,
  },
  {
    name: 'a send the custodian took without an answer',
    ...send,
    gets: async (asked) => {
      await pauseEvent(t, TRANSFER_EVENTS.cleared, true)
      await until('submitting')(asked)
      await pauseEvent(t, TRANSFER_EVENTS.cleared, false)
      await answerLost()
    },
    at: 'submitting',
    effect: 'unknown',
    ...stopped,
  },
  {
    name: 'a send the custodian has',
    ...send,
    gets: until('submitted'),
    at: 'submitted',
    effect: 'left',
    ends: 'settled',
    reason: null,
    money: 'moved',
  },
  {
    name: 'an order that has not gone to the broker',
    ...order,
    at: 'created',
    effect: 'stops',
    ends: 'rejected',
    reason: 'ACCOUNT_PAUSED',
    money: 'back',
  },
  {
    name: 'an order the broker could not be reached for',
    ...order,
    gets: notReached,
    at: 'created',
    effect: 'stops',
    ends: 'rejected',
    reason: 'ACCOUNT_PAUSED',
    money: 'back',
  },
  {
    name: 'an order the broker took without an answer',
    ...order,
    gets: answerLost,
    at: 'created',
    effect: 'stops',
    ends: 'cancelled',
    reason: 'ACCOUNT_PAUSED',
    money: 'back',
  },
  {
    name: 'an order at the broker',
    ...order,
    gets: until('submitted'),
    at: 'submitted',
    effect: 'stops',
    ends: 'cancelled',
    reason: 'ACCOUNT_PAUSED',
    money: 'back',
  },
  {
    name: 'a conversion that has not gone to the issuer',
    ...mint,
    at: 'locked',
    effect: 'stops',
    ends: 'failed',
    reason: 'ACCOUNT_PAUSED',
    money: 'back',
  },
  {
    name: 'a conversion back to dollars that has not gone to the issuer',
    has: has.acusd,
    asks: start('a burn'),
    at: 'locked',
    effect: 'stops',
    ends: 'failed',
    reason: 'ACCOUNT_PAUSED',
    money: 'back',
  },
  {
    name: 'a conversion the issuer could not be reached for',
    ...mint,
    gets: notReached,
    at: 'locked',
    effect: 'stays',
    ends: 'failed',
    reason: 'ACCOUNT_PAUSED',
    money: 'back',
  },
  {
    name: 'a conversion the issuer took without an answer',
    ...mint,
    gets: answerLost,
    at: 'locked',
    effect: 'stays',
    ends: 'confirmed',
    reason: null,
    money: 'moved',
  },
  {
    name: 'a conversion the issuer has',
    ...mint,
    gets: until('submitted'),
    at: 'submitted',
    effect: 'stays',
    ends: 'confirmed',
    reason: null,
    money: 'moved',
  },
  {
    name: 'a deposit the bank was not asked for',
    ...deposit,
    at: 'created',
    effect: 'stops',
    ends: 'failed',
    reason: 'ACCOUNT_FROZEN',
    money: 'back',
  },
  {
    name: 'a deposit the bank could not be reached for',
    ...deposit,
    gets: notReached,
    at: 'created',
    effect: 'stays',
    ends: 'settled',
    reason: null,
    money: 'moved',
  },
  {
    name: 'a deposit the bank took without an answer',
    ...deposit,
    gets: answerLost,
    at: 'created',
    effect: 'stays',
    ends: 'settled',
    reason: null,
    money: 'moved',
  },
  {
    name: 'a deposit the bank has',
    ...deposit,
    gets: until('submitted'),
    at: 'submitted',
    effect: 'stays',
    ends: 'settled',
    reason: null,
    money: 'moved',
  },
]

/** Lets every event run again, and works until nothing is left to do. */
async function settle({ id }: Asked, ends: string) {
  for (const type of PAUSED) await pauseEvent(t, type, false)
  await workUntil(
    world,
    async () =>
      (await recordOf(t, id)).state === ends &&
      (await eventsLeft(t)).length === 0,
    ends
  )
  // And nothing comes of it later
  await world.work()
  await world.work()
}

/** The state of a withdrawal as its customer sees it, on the list and its page. */
async function shownTo({ who, id }: Asked): Promise<string | null> {
  const detail = await transferDetail(t.db, who.customerId, id)
  if (detail?.view.kind !== 'withdrawal') return null
  const { views } = await transferPageView(t.db, who.customerId, { limit: 50 })
  expect(views.find((view) => view.id === id)).toEqual(detail.view)
  return detail.view.state
}

const sum = (money: Record<string, bigint>) =>
  Object.values(money).reduce((all, amount) => all + amount, 0n)

describe.each([
  ['stays frozen', false],
  ['goes on before any of it has run', true],
])('a freeze of an account that %s, against', (_, goesOn) => {
  it.each(STEPS)('$name', async (step) => {
    const asked = await ask(step.has, step.asks)
    const { id, who, before } = asked
    await step.gets?.(asked)
    expect((await recordOf(t, id)).state).toBe(step.at)

    // The page says what a freeze would do
    const shown = outcomeIn((await page(who.customerId)).underWay, id)
    expect(shown).toMatchObject({ effect: step.effect, inForce: false })
    const beforeFreeze = await shownTo(asked)
    expect(beforeFreeze).not.toBe('stopped')

    const { underWay } = await freeze(who)
    const answered = outcomeIn(underWay, id)
    expect(answered).toMatchObject({ effect: step.effect, inForce: true })
    // The customer reads that it was not sent only where that is known
    const stops = beforeFreeze !== null && step.effect === 'stops'
    expect(await shownTo(asked)).toBe(stops ? 'stopped' : beforeFreeze)

    const { length } = lines.handOvers
    if (goesOn) await letGoOn(who)
    await step.then?.(asked)
    const { ends, reason } = step
    await settle(asked, ends)

    expect(await recordOf(t, id)).toMatchObject({ state: ends, reason })
    if (stops) expect(await shownTo(asked)).toBe('stopped')
    // Not one hand-over since, but for the second try of a deposit
    expect(
      lines.handOvers
        .slice(length)
        .filter((handOver) => !isSecondTryOfDeposit(handOver))
    ).toEqual([])

    const after = await moneyOf(t, who.customerId)
    if (step.money === 'back') expect(after).toEqual(before)
    if (step.money === 'set aside') {
      expect(after).not.toEqual(before)
      expect(sum(after)).toBe(sum(before))
    }
    if (step.money === 'moved') expect(after).not.toEqual(before)
  })
})

describe('a freeze while the call to the provider is under way', () => {
  it.each([
    {
      name: 'a payout',
      ...withdrawal,
      effect: 'left',
      ends: 'settled',
      reason: null,
    },
    {
      name: 'a send',
      ...send,
      gets: async (asked: Asked) => {
        await pauseEvent(t, TRANSFER_EVENTS.cleared, true)
        await until('submitting')(asked)
        await pauseEvent(t, TRANSFER_EVENTS.cleared, false)
      },
      effect: 'left',
      ends: 'settled',
      reason: null,
    },
    {
      name: 'an order',
      ...order,
      effect: 'stops',
      ends: 'cancelled',
      reason: 'ACCOUNT_PAUSED',
    },
    {
      name: 'a conversion',
      ...mint,
      effect: 'stays',
      ends: 'confirmed',
      reason: null,
    },
    {
      name: 'a deposit',
      ...deposit,
      effect: 'stays',
      ends: 'settled',
      reason: null,
    },
  ] as {
    name: string
    has: MoneyFlow['has']
    asks: MoneyFlow['start']
    gets?: Step['gets']
    effect: FreezeEffect
    ends: string
    reason: string | null
  }[])('waits for the answer of $name, and says so', async (step) => {
    const asked = await ask(step.has, step.asks)
    await step.gets?.(asked)

    const { reached, letThrough } = lines.holdNext()
    const working = world.work()
    await reached
    let isDone = false
    const freezing = freeze(asked.who).finally(() => {
      isDone = true
    })
    // The freeze waits for the row that the hand-over holds
    await untilSomeoneWaits(t)
    expect(isDone).toBe(false)
    letThrough()
    await working

    const { underWay } = await freezing
    expect(outcomeIn(underWay, asked.id)).toMatchObject({
      effect: step.effect,
      inForce: true,
    })
    await settle(asked, step.ends)
    expect(await recordOf(t, asked.id)).toMatchObject({
      state: step.ends,
      reason: step.reason,
    })
    // The one that was under way, which ended before the freeze committed
    expect(lines.handOvers).toHaveLength(1)
  })
})

describe('a freeze that waits for a call', () => {
  it('does not wait for a row that only points at the customer', async () => {
    const who = await world.customerWith(has.dollars)
    let isDone = false
    const { freezing } = await withTx(t.db, async (tx) => {
      // As the foreign key of a new hold or application takes the row
      await tx
        .select()
        .from(customers)
        .where(eq(customers.id, who.customerId))
        .for('key share')
      const freezing = freeze(who).finally(() => {
        isDone = true
      })
      await doneOrWaitingOnLock(t, () => isDone)
      expect(isDone).toBe(true)
      return { freezing }
    })
    await freezing
  })

  it('is next in line, and nothing that comes after it is handed over first', async () => {
    const who = await world.customerWith({
      cents: 10_000_00n,
      acusdCents: 100_00n,
    })
    const made = async (asks: MoneyFlow['start']) => {
      const answer = await world.ask(await asks(world, who))
      return (answer.transfer ?? answer.order ?? answer.conversion).id
    }
    await pauseEvent(t, TRANSFER_EVENTS.cleared, true)
    const payout = await made(withdrawal.asks)
    const others = [await made(send.asks)]
    for (const id of [payout, ...others]) await until('submitting')({ id, who })
    for (const { asks } of [order, mint, deposit]) others.push(await made(asks))
    await pauseEvent(t, TRANSFER_EVENTS.cleared, false)

    const { reached, letThrough } = lines.holdNext()
    const working = [workBeside(world)]
    await reached
    const freezing = freeze(who)
    await untilSomeoneWaits(t)
    // Each of the others is about to go out now, on an instance of its own
    working.push(...others.map(() => workBeside(world)))
    await untilTrue(
      async () =>
        lines.handOvers.length > 0 ||
        (await sessionsWaiting(t)) === 1 + others.length,
      'each of them to wait for its turn'
    )
    letThrough()
    await Promise.all([...working, freezing])

    await workUntil(
      world,
      async () => (await eventsLeft(t)).length === 0,
      'the end'
    )
    expect(lines.handOvers).toMatchObject([{ what: 'payout', frozen: false }])
    expect(
      await Promise.all(others.map((id) => recordOf(t, id)))
    ).toMatchObject([
      { state: 'parked', reason: 'CUSTOMER_NOT_PAYABLE' },
      { state: 'rejected', reason: 'ACCOUNT_PAUSED' },
      { state: 'failed', reason: 'ACCOUNT_PAUSED' },
      { state: 'failed', reason: 'ACCOUNT_FROZEN' },
    ])
  })
})

describe('a freeze and a new request at the same moment', () => {
  const REQUESTS = [
    { name: 'a withdrawal', table: 'transfers', ...withdrawal, ...stopped },
    { name: 'a send', table: 'transfers', ...send, ...notTold },
    {
      name: 'an order',
      table: 'orders',
      ...order,
      ends: 'rejected',
      reason: 'ACCOUNT_PAUSED',
    },
    {
      name: 'a conversion',
      table: 'conversions',
      ...mint,
      ends: 'failed',
      reason: 'ACCOUNT_PAUSED',
    },
    {
      name: 'a deposit',
      table: 'transfers',
      ...deposit,
      ends: 'failed',
      reason: 'ACCOUNT_FROZEN',
    },
  ]

  it.each(REQUESTS)(
    'counts $name that came first, and stops it',
    async ({ table, has: owns, asks, ends, reason }) => {
      const who = await world.customerWith(owns ?? {})
      const request = await asks(world, who)
      // The request holds the customer, and waits to write its record
      const both = await whileLocked(table, async () => {
        const asking = world.ask(request)
        await untilSomeoneWaits(t, 1)
        const freezing = freeze(who)
        await untilSomeoneWaits(t, 2)
        return { asking, freezing }
      })

      const made = await both.asking
      const { id } = made.transfer ?? made.order ?? made.conversion
      const { underWay } = await both.freezing
      expect(outcomeIn(underWay, id)).toMatchObject({
        effect: 'stops',
        inForce: true,
      })
      await settle({ id, who }, ends)
      expect(await recordOf(t, id)).toMatchObject({ state: ends, reason })
      expect(lines.handOvers).toEqual([])
    }
  )

  it.each(REQUESTS)(
    'refuses $name that came second',
    async ({ table, has: owns, asks }) => {
      const who = await world.customerWith(owns ?? {})
      const before = await moneyOf(t, who.customerId)
      const { route, body } = await asks(world, who)
      // The freeze holds the customer, and waits to write its move
      const both = await whileLocked('state_transitions', async () => {
        const freezing = freeze(who)
        await untilSomeoneWaits(t, 1)
        const asking = callRoute(route, who, { body })
        await untilSomeoneWaits(t, 2)
        return { asking, freezing }
      })

      await both.freezing
      const response = await both.asking
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({
        code: 'ACCOUNT_RESTRICTED',
      })
      const { rows } = await t.pool.query(
        `select 1 from ${table} where customer_id = $1`,
        [who.customerId]
      )
      expect(rows).toEqual([])
      expect(await moneyOf(t, who.customerId)).toEqual(before)
      await world.work()
      expect(lines.handOvers).toEqual([])
    }
  )

  it.each(REQUESTS)(
    'refuses $name that comes while the freeze waits for another one',
    async ({ table, has: owns, asks }) => {
      const who = await world.customerWith(owns ?? {})
      const { route, body } = await asks(world, who)
      // The first holds the customer, and the freeze waits for it. Somebody
      // who goes on asking must not keep the freeze waiting for ever
      const { answers, freezing } = await whileLocked(table, async () => {
        const first = callRoute(route, who, { body })
        await untilSomeoneWaits(t, 1)
        const freezing = freeze(who)
        await untilSomeoneWaits(t, 2)
        const second = callRoute(route, who, { body })
        await untilSomeoneWaits(t, 3)
        return { answers: [first, second], freezing }
      })

      await freezing
      const [first, second] = await Promise.all(answers)
      expect(first.status).toBe(201)
      expect(second.status).toBe(403)
      expect(await second.json()).toMatchObject({ code: 'ACCOUNT_RESTRICTED' })
      await world.work()
      expect(lines.handOvers).toEqual([])
    }
  )
})

describe('a freeze in the middle of everything', () => {
  /** The same numbers in the same order for the same seed. */
  function dice(seed: number) {
    let state = seed
    return (below: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
      return state % below
    }
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'hands over nothing after it has committed (%i)',
    async (seed) => {
      const roll = dice(seed * 7_919)
      const who = await world.customerWith({
        cents: 1_000_00n,
        acusdCents: 500_00n,
      })
      lines.slowness = 5 + roll(20)
      const wait = (ms: number) => new Promise((later) => setTimeout(later, ms))

      const asks = [withdrawal, withdrawal, send, order, mint, mint, deposit]
      const requests = await Promise.all(
        asks.map(({ asks: request }) => request(world, who))
      )
      const asking = requests.map(async ({ route, body }) => {
        await wait(roll(250))
        return callRoute(route, who, { body })
      })
      let isFrozen = false
      const working = [0, 1].map(async () => {
        while (!isFrozen) await world.work()
      })
      await wait(100 + roll(250))
      const { underWay } = await freeze(who)
      isFrozen = true
      const answers = await Promise.all(asking)
      await Promise.all(working)
      // Taken, or too late: the account is frozen, or the session is over
      for (const { status } of answers) {
        expect([201, 401, 403]).toContain(status)
      }

      // Everything that was asked for ends, or waits for a person
      await workUntil(
        world,
        async () => (await eventsLeft(t)).length === 0,
        'the end'
      )
      for (let round = 0; round < 6; round += 1) await world.work()

      const { rows } = await t.pool.query<{ id: string; state: string }>(
        `select id, state from transfers where customer_id = $1
         union all select id, state from orders where customer_id = $1
         union all select id, state from conversions where customer_id = $1`,
        [who.customerId]
      )
      const handedOver = new Set(
        lines.handOvers.map(({ key }) => key.split(':').at(-1))
      )
      for (const { id, state } of rows) {
        const outcome = outcomeIn(underWay, id)
        // What the freeze said had not left, has not
        if (outcome?.effect === 'stops' && !handedOver.has(id)) {
          expect(['parked', 'exchanging', 'rejected', 'failed']).toContain(
            state
          )
        }
        expect(['submitting', 'locked', 'created']).not.toContain(state)
      }
      expect(brokenPromises()).toEqual([])
    }
  )
})

describe('what stays as it is', () => {
  it('keeps the part of an order that filled first', async () => {
    let isCancelled = false
    const fill = {
      fillId: `fill-${crypto.randomUUID()}`,
      quantity: 250_000n,
      price: priceBand('NOVA').low - 1n,
      executedAt: new Date('2026-05-04T08:59:00.000Z'),
      settlesAt: new Date('2026-05-04T08:59:00.000Z'),
    }
    const report = (ref: string) => ({
      ref,
      status: isCancelled
        ? ('cancelled' as const)
        : ('partially_filled' as const),
      fills: [fill],
      reason: null,
    })
    const broker: BrokerPort = {
      placeOrder: async ({ orderId }) => ({ ref: orderId }),
      getOrder: async (ref) => report(ref),
      findOrder: async () => null,
      cancelOrder: async ({ ref }) => {
        isCancelled = true
        return report(ref)
      },
    }
    brokerProvider.override(broker)
    const asked = await ask(has.trader, buyThatWaits)
    await until('partially_filled')(asked)
    const { underWay } = await freeze(asked.who)
    expect(outcomeIn(underWay, asked.id)?.effect).toBe('stops')
    await settle(asked, 'cancelled')

    expect((await recordOf(t, asked.id)).reason).toBe('ACCOUNT_PAUSED')
    const fills = await t.db
      .select()
      .from(orderFills)
      .where(eq(orderFills.orderId, asked.id))
    expect(fills).toHaveLength(1)
    // A quarter of a share, and no dollar is left set aside
    const money = await moneyOf(t, asked.who.customerId)
    expect(money['NOVA available']).toBe(250_000n)
    expect(money['USD locked']).toBeUndefined()
  })

  describe('what another provider hears of the customer', () => {
    /** A send of before a freeze, about to tell who its customer is. */
    async function sendAboutToTell() {
      const asked = await ask(send.has, send.asks)
      await stopBefore(TRANSFER_EVENTS.travel_rule_due)()
      await freeze(asked.who)
      return asked
    }
    const goOnToTell = async () => {
      await pauseEvent(t, TRANSFER_EVENTS.travel_rule_due, false)
      await world.work()
    }
    const nothingTold = {
      state: 'in_review',
      reviewReason: 'CUSTOMER_NOT_PAYABLE',
      providerReference: null,
    }

    it.each([
      ['stays frozen', false],
      ['goes on', true],
    ])('is nothing once the account was frozen and %s', async (_, goesOn) => {
      const asked = await sendAboutToTell()
      if (goesOn) await letGoOn(asked.who)
      await goOnToTell()
      expect(await travelRuleStateOf(t, asked.id)).toMatchObject(nothingTold)
    })

    it('is what a person decides who asks again, and the payout waits for another decision', async () => {
      const asked = await sendAboutToTell()
      await letGoOn(asked.who)
      await goOnToTell()
      await askAgain(asked)
      await settle(asked, 'parked')
      const record = await travelRuleStateOf(t, asked.id)
      expect(record).toMatchObject({ state: 'satisfied', method: 'exchanged' })
      expect(record?.providerReference).not.toBeNull()
      expect(lines.handOvers).toEqual([])

      await sendOn(asked)
      await settle(asked, 'settled')
      expect(lines.handOvers).toMatchObject([{ what: 'send', frozen: false }])
    })

    it('is nothing again after a freeze that came once a person had asked again', async () => {
      const asked = await sendAboutToTell()
      await letGoOn(asked.who)
      await goOnToTell()
      await pauseEvent(t, TRANSFER_EVENTS.travel_rule_due, true)
      await askAgain(asked)
      await freeze(asked.who)
      await letGoOn(asked.who)
      await goOnToTell()
      expect(await travelRuleStateOf(t, asked.id)).toMatchObject(nothingTold)
    })
  })

  it('parks a payout again that a person sends on while the account is frozen', async () => {
    const asked = await ask(withdrawal.has, withdrawal.asks)
    await freeze(asked.who)
    await until('parked')(asked)
    await sendOn(asked)
    expect((await recordOf(t, asked.id)).state).toBe('submitting')
    await settle(asked, 'parked')
    expect(await parksOf(asked.id)).toHaveLength(2)
    expect(lines.handOvers).toEqual([])
    // Sending it on was a decision about it, and still only while it is
    // frozen: it does not go out by itself later either
    await letGoOn(asked.who)
    await settle(asked, 'parked')
    expect(lines.handOvers).toEqual([])
  })

  it('pays out a parked payout once the account goes on and a person sends it on', async () => {
    const asked = await ask(withdrawal.has, withdrawal.asks)
    await freeze(asked.who)
    await until('parked')(asked)
    await letGoOn(asked.who)
    // Letting the account go on has not sent it
    await world.work()
    expect((await recordOf(t, asked.id)).state).toBe('parked')
    expect(lines.handOvers).toEqual([])

    await sendOn(asked)
    await settle(asked, 'settled')
    expect(lines.handOvers).toMatchObject([{ what: 'payout', frozen: false }])
  })

  it('stops a payout again that was sent on and frozen a second time', async () => {
    const asked = await ask(withdrawal.has, withdrawal.asks)
    await freeze(asked.who)
    await until('parked')(asked)
    await letGoOn(asked.who)
    await pauseEvent(t, TRANSFER_EVENTS.cleared, true)
    await sendOn(asked)
    await freeze(asked.who)
    await letGoOn(asked.who)
    await settle(asked, 'parked')
    expect(lines.handOvers).toEqual([])
  })

  it('leaves the payments of everybody else alone', async () => {
    const other = await ask(withdrawal.has, withdrawal.asks)
    const { who } = await ask(withdrawal.has, withdrawal.asks)
    await freeze(who)
    await settle(other, 'settled')
    expect((await recordOf(t, other.id)).reason).toBeNull()
  })
})

describe('carrying on with a payout of before a freeze', () => {
  const rowOf = async (id: string) =>
    (await t.db.select().from(transfers).where(eq(transfers.id, id)))[0]

  /** One member of staff sends a parked payout on: 200, or 202 for a request. */
  async function carryOn({ id }: Asked) {
    const { version } = await rowOf(id)
    return callRoute(resolveTransfer, world.staff, {
      params: { transferId: id },
      body: {
        to: 'submitting',
        note: 'PROVIDER_WORKING_AGAIN',
        expectedVersion: version,
      },
    })
  }

  /** Another one approves what was asked for. */
  async function approve({ id }: Asked) {
    const [request] = await t.db
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.subjectId, id),
          eq(approvalRequests.state, 'pending')
        )
      )
    return callRoute(approveApproval, world.colleague, {
      params: { approvalId: request.id },
      body: { expectedVersion: request.version },
    })
  }

  /** What was handed over since the last time somebody asked. */
  const handedOver = () => lines.handOvers.splice(0)

  it('takes two people, also when it was parked for another reason', async () => {
    world.secondPerson(true)
    const asked = await ask(withdrawal.has, withdrawal.asks)
    await givenUp(asked)
    // The bank was down. To ask it again decides nothing, so one is enough
    expect((await carryOn(asked)).status).toBe(200)
    await givenUp(asked)
    await freeze(asked.who)
    await letGoOn(asked.who)
    handedOver()

    const answer = await carryOn(asked)
    expect(answer.status).toBe(202)
    expect(await answer.json()).toMatchObject({
      state: 'parked',
      park: { reason: 'PROVIDER_RETRIES_EXHAUSTED' },
      payout: { payable: true, frozenSince: true },
      exits: [
        { to: 'submitting', secondPerson: true },
        { to: 'settled', secondPerson: true },
        { to: 'failed', secondPerson: true },
      ],
    })
    await world.work()
    expect(handedOver()).toEqual([])

    expect((await approve(asked)).status).toBe(200)
    await settle(asked, 'settled')
    expect(handedOver()).toMatchObject([{ what: 'payout', frozen: false }])
  })

  it('counts as let through alone when one person was enough', async () => {
    world.secondPerson('50')
    const who = await world.customerWith(has.trader)
    const request = await withdrawal.asks(world, who)
    const [first, second] = [
      await world.ask(request),
      await world.ask(request),
    ].map(({ transfer: { id } }) => ({ id, who }))
    await givenUp(first)
    await until('parked')(second)
    await freeze(who)
    await letGoOn(who)
    // 40 dollars, and then 80
    expect((await carryOn(first)).status).toBe(200)
    expect((await carryOn(second)).status).toBe(202)
  })

  it('sees a freeze that came a moment before', async () => {
    world.secondPerson(true)
    const asked = await ask(withdrawal.has, withdrawal.asks)
    await givenUp(asked)
    // The freeze holds the customer, and waits to write its move
    const both = await whileLocked('state_transitions', async () => {
      const freezing = freeze(asked.who)
      await untilSomeoneWaits(t, 1)
      const carryingOn = carryOn(asked)
      await untilSomeoneWaits(t, 2)
      return { freezing, carryingOn }
    })
    await both.freezing
    expect((await both.carryingOn).status).toBe(202)
  })

  describe('once two people were asked', () => {
    /** A payout that a freeze stopped, with a request to carry on with it. */
    async function askedToCarryOn() {
      world.secondPerson(true)
      const asked = await ask(withdrawal.has, withdrawal.asks)
      await freeze(asked.who)
      await until('parked')(asked)
      await letGoOn(asked.who)
      expect((await carryOn(asked)).status).toBe(202)
      return asked
    }
    const outOfDate = async (response: Response) => {
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({
        code: 'APPROVAL_SUBJECT_CHANGED',
      })
    }

    it('begins again after another freeze, which only one of them has seen', async () => {
      const asked = await askedToCarryOn()
      await freeze(asked.who)
      await letGoOn(asked.who)
      await outOfDate(await approve(asked))
      await settle(asked, 'parked')
      expect(lines.handOvers).toEqual([])

      expect((await carryOn(asked)).status).toBe(202)
      expect((await approve(asked)).status).toBe(200)
      await settle(asked, 'settled')
      expect(lines.handOvers).toMatchObject([{ what: 'payout', frozen: false }])
    })

    it('begins again also when that freeze came a moment before the approval', async () => {
      const asked = await askedToCarryOn()
      const both = await whileLocked('state_transitions', async () => {
        const freezing = freeze(asked.who)
        await untilSomeoneWaits(t, 1)
        const approving = approve(asked)
        await untilSomeoneWaits(t, 2)
        return { freezing, approving }
      })
      await both.freezing
      await outOfDate(await both.approving)
    })
  })
})

describe('a provider that hangs', () => {
  it('holds a freeze up until the deadline of the call, and is not asked again', async () => {
    const asked = await ask(withdrawal.has, withdrawal.asks)
    const { reached } = lines.holdNext()
    const working = world.work()
    await reached
    const since = Date.now()
    const { underWay } = await freeze(asked.who)
    expect(Date.now() - since).toBeLessThan(PROVIDER_DEADLINE_MS.rails + 3_000)
    // Nobody here can say what became of the call
    expect(outcomeIn(underWay, asked.id)?.effect).toBe('unknown')
    await working
    await settle(asked, 'parked')
    expect((await recordOf(t, asked.id)).reason).toBe('CUSTOMER_NOT_PAYABLE')
    const [park] = await parksOf(asked.id)
    expect(park.detail).toMatchObject({ providerMayHave: true })
    expect(lines.handOvers).toEqual([])
  })
})

describe('a hold that nobody decides', () => {
  it.each([
    [
      'a withdrawal',
      has.dollars,
      start('a held withdrawal that staff release'),
      'USD locked',
    ],
    ['a send', has.acusd, heldSend, 'ACUSD locked'],
  ])(
    'keeps the money of %s locked in a frozen account for as long as it is open',
    async (_, owned, asks, locked) => {
      const asked = await ask(owned, asks)
      await until('held')(asked)
      const { customerId } = asked.who
      const before = await moneyOf(t, customerId)
      expect(before[locked]).toBeGreaterThan(0n)
      await freeze(asked.who)

      for (const days of [1, 30, 365]) {
        world.wait(days * 24 * 3_600_000)
        await world.work()
        await world.work()
      }

      expect((await recordOf(t, asked.id)).state).toBe('held')
      expect(await moneyOf(t, customerId)).toEqual(before)
      const [hold] = await t.db
        .select()
        .from(screeningHolds)
        .where(eq(screeningHolds.subjectId, asked.id))
      expect(hold).toMatchObject({ state: 'open', decidedAt: null })
    }
  )
})
