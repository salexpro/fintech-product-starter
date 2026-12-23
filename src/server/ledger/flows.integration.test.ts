import { and, eq, like, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Journal } from '~domain/ledger/journal'
import {
  acusdFor,
  burnConfirmed,
  burnLocked,
  burnReserved,
  burnSubmitted,
  buyFilled,
  buyLocked,
  buyReleased,
  depositInitiated,
  depositSettled,
  mintAccepted,
  mintConfirmed,
  mintLocked,
  mintReserved,
  mintSubmitted,
  sellFilled,
  sellLocked,
  sellReleased,
  tradeSettled,
  withdrawalLocked,
  withdrawalSettled,
} from '~domain/ledger/templates'
import { getInstrument } from '~domain/money/assets'
import { notional } from '~domain/money/notional'
import { withTx } from '~server/db/client'
import { ledgerAccounts, ledgerBalances } from '~server/db/schema'
import { uuidV5 } from '~server/outbox/event-id'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { postJournals as post } from '~test/setup/test-ledger'

import { customerBalances } from './balances'

// Every sequence of templates a flow posts, walked through post() on a
// real database. After every commit the customer must see at least
// what they are owed: available, pending and locked together, per
// asset. Dollars and ACUSD count as one, one to one, because a
// conversion turns one into the other. A step that hides money, even
// for a moment, is a customer who opens the app and finds it gone.

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

/** ACUSD minor units in a cent. Dollars are counted in ACUSD units. */
const PER_CENT = 10_000n

/** What a customer is owed, or sees: dollars, and shares by symbol. */
interface Holding {
  dollars: bigint
  shares?: Partial<Record<'ACME' | 'NOVA' | 'ORBT', bigint>>
}

interface Step {
  /** What happened, for the message when the check fails. */
  name: string
  /** Posted together, in one call: one commit point. */
  journals: readonly Journal[]
  /** What the customer is owed once the step has committed. */
  owed: Holding
}

async function visibleTo(customerId: string): Promise<Holding> {
  const seen: Holding = { dollars: 0n, shares: {} }
  for (const balance of await customerBalances(t.db, customerId)) {
    const total = balance.available + balance.pending + balance.locked
    const code = balance.asset.code
    if (code === 'USD') seen.dollars += total * PER_CENT
    else if (code === 'ACUSD') seen.dollars += total
    else if (total !== 0n) seen.shares![code as 'ACME'] = total
  }
  return seen
}

/** Where the customer sees less than they are owed. Empty when fine. */
function shortfalls(seen: Holding, owed: Holding): string[] {
  const short: string[] = []
  if (seen.dollars < owed.dollars) {
    short.push(`dollars: sees ${seen.dollars}, owed ${owed.dollars}`)
  }
  for (const [symbol, quantity] of Object.entries(owed.shares ?? {})) {
    const has = seen.shares?.[symbol as 'ACME'] ?? 0n
    if (has < quantity!) short.push(`${symbol}: sees ${has}, owed ${quantity}`)
  }
  return short
}

/**
 * Posts each step in a transaction of its own and checks what the
 * customer sees after it. Returns every shortfall, by step.
 */
async function walk(customerId: string, steps: readonly Step[]) {
  const problems: string[] = []
  for (const step of steps) {
    await withTx(t.db, (tx) => post(tx, ...step.journals))
    for (const short of shortfalls(await visibleTo(customerId), step.owed)) {
      problems.push(`after ${step.name}: ${short}`)
    }
  }
  return { problems, end: await visibleTo(customerId) }
}

let count = 0
const ref = (prefix: string) => {
  count += 1
  return uuidV5(`${prefix}_${count}`)
}

const usd = (cents: bigint) => cents * PER_CENT

type FillInput = Parameters<typeof buyFilled>[0]

/**
 * A fill and its cash settlement, which the mock broker does at once and
 * the order flow posts in the same transaction. A fill of no cents has
 * nothing to settle.
 */
const settlement = (side: 'buy' | 'sell') => (input: FillInput) =>
  input.amount === 0n
    ? []
    : [tradeSettled({ fillId: input.fillId, side, amount: input.amount })]
const settlementRevert = (side: 'buy' | 'sell') => (input: FillInput) =>
  input.amount === 0n
    ? []
    : [
        tradeSettled.revert({
          fillId: input.fillId,
          side,
          amount: input.amount,
        }),
      ]

const buyFill = Object.assign(
  (input: FillInput) => [buyFilled(input), ...settlement('buy')(input)],
  {
    // The settlement is undone first, as it was posted last
    revert: (input: FillInput) => [
      ...settlementRevert('buy')(input),
      buyFilled.revert(input),
    ],
  }
)
const sellFill = Object.assign(
  (input: FillInput) => [sellFilled(input), ...settlement('sell')(input)],
  {
    revert: (input: FillInput) => [
      ...settlementRevert('sell')(input),
      sellFilled.revert(input),
    ],
  }
)

/** Dollars in, settled: where most walks start. */
function deposited(customerId: string, cents: bigint): Step[] {
  const deposit = { transferId: ref('dep'), customerId, amount: cents }
  return [
    {
      name: 'deposit.initiated',
      journals: [depositInitiated(deposit)],
      owed: { dollars: usd(cents) },
    },
    {
      name: 'deposit.settled',
      journals: [depositSettled(deposit)],
      owed: { dollars: usd(cents) },
    },
  ]
}

/** Dollars turned into ACUSD, the whole way. */
function minted(customerId: string, cents: bigint, owed: bigint): Step[] {
  const mint = { conversionId: ref('mint'), customerId, usdAmount: cents }
  return [
    {
      name: 'mint.locked',
      journals: [mintLocked(mint)],
      owed: { dollars: owed },
    },
    {
      name: 'mint.accepted',
      journals: mintAccepted(mint),
      owed: { dollars: owed },
    },
    {
      name: 'mint.confirmed',
      journals: [mintConfirmed(mint)],
      owed: { dollars: owed },
    },
  ]
}

const ACME = getInstrument('ACME')
const SHARE = 1_000_000n
// 125.5000 dollars a share
const PRICE = 1_255_000n

/** Two shares of ACME bought at PRICE, from an order of 300 dollars. */
function bought(customerId: string, owedDollars: bigint) {
  const order = { orderId: ref('ord'), customerId, amount: 30_000n }
  const cost = notional({
    instrument: ACME,
    side: 'buy',
    quantity: 2n * SHARE,
    price: PRICE,
  })
  const fill = {
    fillId: ref('fil'),
    customerId,
    symbol: 'ACME' as const,
    quantity: 2n * SHARE,
    amount: cost,
  }
  const after = {
    dollars: owedDollars - usd(cost),
    shares: { ACME: 2n * SHARE },
  }
  return {
    order,
    fill,
    cost,
    after,
    steps: [
      {
        name: 'buy.locked',
        journals: [buyLocked(order)],
        owed: { dollars: owedDollars },
      },
      { name: 'buy.filled', journals: buyFill(fill), owed: after },
      {
        name: 'buy.released',
        journals: [buyReleased({ ...order, amount: order.amount - cost })],
        owed: after,
      },
    ] satisfies Step[],
  }
}

type Walk = (customerId: string) => Step[]

const walks: Record<string, Walk> = {
  'a deposit': (customerId) => deposited(customerId, 50_000n),

  'a deposit the bank returns before it settles': (customerId) => {
    const deposit = { transferId: ref('dep'), customerId, amount: 50_000n }
    return [
      {
        name: 'deposit.initiated',
        journals: [depositInitiated(deposit)],
        owed: { dollars: usd(50_000n) },
      },
      {
        name: 'deposit.initiated.reverted',
        journals: [depositInitiated.revert(deposit)],
        owed: { dollars: 0n },
      },
    ]
  },

  'a deposit the bank returns after it settled': (customerId) => {
    const deposit = { transferId: ref('dep'), customerId, amount: 50_000n }
    return [
      {
        name: 'deposit.initiated',
        journals: [depositInitiated(deposit)],
        owed: { dollars: usd(50_000n) },
      },
      {
        name: 'deposit.settled',
        journals: [depositSettled(deposit)],
        owed: { dollars: usd(50_000n) },
      },
      {
        name: 'deposit.settled.reverted',
        journals: [depositSettled.revert(deposit)],
        owed: { dollars: 0n },
      },
      {
        name: 'deposit.initiated.reverted',
        journals: [depositInitiated.revert(deposit)],
        owed: { dollars: 0n },
      },
    ]
  },

  'a withdrawal of dollars': (customerId) => {
    const withdrawal = {
      transferId: ref('wd'),
      customerId,
      asset: 'USD' as const,
      amount: 20_000n,
    }
    return [
      ...deposited(customerId, 50_000n),
      {
        name: 'withdrawal.locked',
        journals: [withdrawalLocked(withdrawal)],
        owed: { dollars: usd(50_000n) },
      },
      {
        name: 'withdrawal.settled',
        journals: [withdrawalSettled(withdrawal)],
        owed: { dollars: usd(30_000n) },
      },
    ]
  },

  'a withdrawal of dollars that is rejected, and one whose payout comes back': (
    customerId
  ) => {
    const rejected = {
      transferId: ref('wd'),
      customerId,
      asset: 'USD' as const,
      amount: 20_000n,
    }
    const returned = { ...rejected, transferId: ref('wd') }
    const all = { dollars: usd(50_000n) }
    return [
      ...deposited(customerId, 50_000n),
      {
        name: 'withdrawal.locked',
        journals: [withdrawalLocked(rejected)],
        owed: all,
      },
      {
        name: 'withdrawal.locked.reverted',
        journals: [withdrawalLocked.revert(rejected)],
        owed: all,
      },
      {
        name: 'withdrawal.locked',
        journals: [withdrawalLocked(returned)],
        owed: all,
      },
      {
        name: 'withdrawal.settled',
        journals: [withdrawalSettled(returned)],
        owed: { dollars: usd(30_000n) },
      },
      {
        name: 'withdrawal.settled.reverted',
        journals: [withdrawalSettled.revert(returned)],
        owed: all,
      },
      {
        name: 'withdrawal.locked.reverted',
        journals: [withdrawalLocked.revert(returned)],
        owed: all,
      },
    ]
  },

  'a withdrawal of ACUSD, one rejected, and one whose payout comes back': (
    customerId
  ) => {
    const all = { dollars: usd(50_000n) }
    const make = () => ({
      transferId: ref('wd'),
      customerId,
      asset: 'ACUSD' as const,
      amount: acusdFor(10_000n),
    })
    const [settles, rejected, returned] = [make(), make(), make()]
    return [
      ...deposited(customerId, 50_000n),
      ...minted(customerId, 40_000n, usd(50_000n)),
      {
        name: 'withdrawal.locked',
        journals: [withdrawalLocked(settles)],
        owed: all,
      },
      {
        name: 'withdrawal.settled',
        journals: [withdrawalSettled(settles)],
        owed: { dollars: usd(40_000n) },
      },
      {
        name: 'withdrawal.locked',
        journals: [withdrawalLocked(rejected)],
        owed: { dollars: usd(40_000n) },
      },
      {
        name: 'withdrawal.locked.reverted',
        journals: [withdrawalLocked.revert(rejected)],
        owed: { dollars: usd(40_000n) },
      },
      {
        name: 'withdrawal.locked',
        journals: [withdrawalLocked(returned)],
        owed: { dollars: usd(40_000n) },
      },
      {
        name: 'withdrawal.settled',
        journals: [withdrawalSettled(returned)],
        owed: { dollars: usd(30_000n) },
      },
      {
        name: 'withdrawal.settled.reverted',
        journals: [withdrawalSettled.revert(returned)],
        owed: { dollars: usd(40_000n) },
      },
      {
        name: 'withdrawal.locked.reverted',
        journals: [withdrawalLocked.revert(returned)],
        owed: { dollars: usd(40_000n) },
      },
    ]
  },

  'a mint': (customerId) => [
    ...deposited(customerId, 50_000n),
    ...minted(customerId, 40_000n, usd(50_000n)),
  ],

  'a mint that fails before the issuer accepts it': (customerId) => {
    const mint = {
      conversionId: ref('mint'),
      customerId,
      usdAmount: 40_000n,
    }
    const all = { dollars: usd(50_000n) }
    return [
      ...deposited(customerId, 50_000n),
      { name: 'mint.locked', journals: [mintLocked(mint)], owed: all },
      {
        name: 'mint.locked.reverted',
        journals: [mintLocked.revert(mint)],
        owed: all,
      },
    ]
  },

  'a mint that fails on chain after the issuer accepted it': (customerId) => {
    const mint = {
      conversionId: ref('mint'),
      customerId,
      usdAmount: 40_000n,
    }
    const all = { dollars: usd(50_000n) }
    return [
      ...deposited(customerId, 50_000n),
      { name: 'mint.locked', journals: [mintLocked(mint)], owed: all },
      { name: 'mint.accepted', journals: mintAccepted(mint), owed: all },
      {
        name: 'mint.accepted.reverted',
        journals: mintAccepted.revert(mint),
        owed: all,
      },
      {
        name: 'mint.locked.reverted',
        journals: [mintLocked.revert(mint)],
        owed: all,
      },
    ]
  },

  'a burn': (customerId) => {
    const burn = {
      conversionId: ref('burn'),
      customerId,
      usdAmount: 15_000n,
    }
    const all = { dollars: usd(50_000n) }
    return [
      ...deposited(customerId, 50_000n),
      ...minted(customerId, 40_000n, usd(50_000n)),
      { name: 'burn.locked', journals: [burnLocked(burn)], owed: all },
      { name: 'burn.reserved', journals: [burnReserved(burn)], owed: all },
      { name: 'burn.submitted', journals: [burnSubmitted(burn)], owed: all },
      { name: 'burn.confirmed', journals: [burnConfirmed(burn)], owed: all },
    ]
  },

  'a burn that fails on chain, undone step by step': (customerId) => {
    const burn = {
      conversionId: ref('burn'),
      customerId,
      usdAmount: 15_000n,
    }
    const all = { dollars: usd(50_000n) }
    return [
      ...deposited(customerId, 50_000n),
      ...minted(customerId, 40_000n, usd(50_000n)),
      { name: 'burn.locked', journals: [burnLocked(burn)], owed: all },
      { name: 'burn.reserved', journals: [burnReserved(burn)], owed: all },
      { name: 'burn.submitted', journals: [burnSubmitted(burn)], owed: all },
      {
        name: 'burn.submitted.reverted',
        journals: [burnSubmitted.revert(burn)],
        owed: all,
      },
      {
        name: 'burn.reserved.reverted',
        journals: [burnReserved.revert(burn)],
        owed: all,
      },
      {
        name: 'burn.locked.reverted',
        journals: [burnLocked.revert(burn)],
        owed: all,
      },
    ]
  },

  'a buy': (customerId) => [
    ...deposited(customerId, 50_000n),
    ...bought(customerId, usd(50_000n)).steps,
  ],

  'a buy that is rejected, and one whose fill is broken': (customerId) => {
    const all = { dollars: usd(50_000n) }
    const rejected = { orderId: ref('ord'), customerId, amount: 30_000n }
    const { order, fill, steps } = bought(customerId, usd(50_000n))
    return [
      ...deposited(customerId, 50_000n),
      { name: 'buy.locked', journals: [buyLocked(rejected)], owed: all },
      {
        name: 'buy.locked.reverted',
        journals: [buyLocked.revert(rejected)],
        owed: all,
      },
      ...steps.slice(0, 2),
      {
        name: 'buy.filled.reverted',
        journals: buyFill.revert(fill),
        owed: all,
      },
      {
        name: 'buy.released',
        journals: [buyReleased(order)],
        owed: all,
      },
    ]
  },

  'a sell': (customerId) => {
    const { after, steps } = bought(customerId, usd(50_000n))
    const order = {
      orderId: ref('ord'),
      customerId,
      symbol: 'ACME' as const,
      quantity: 2n * SHARE,
    }
    const proceeds = notional({
      instrument: ACME,
      side: 'sell',
      quantity: SHARE,
      price: PRICE,
    })
    const fill = {
      fillId: ref('fil'),
      customerId,
      symbol: 'ACME' as const,
      quantity: SHARE,
      amount: proceeds,
    }
    const sold = {
      dollars: after.dollars + usd(proceeds),
      shares: { ACME: SHARE },
    }
    return [
      ...deposited(customerId, 50_000n),
      ...steps,
      { name: 'sell.locked', journals: [sellLocked(order)], owed: after },
      { name: 'sell.filled', journals: sellFill(fill), owed: sold },
      {
        name: 'sell.released',
        journals: [sellReleased({ ...order, quantity: SHARE })],
        owed: sold,
      },
    ]
  },

  'a sell that is rejected, and one whose fill is broken': (customerId) => {
    const { after, steps } = bought(customerId, usd(50_000n))
    const make = () => ({
      orderId: ref('ord'),
      customerId,
      symbol: 'ACME' as const,
      quantity: 2n * SHARE,
    })
    const [rejected, broken] = [make(), make()]
    const proceeds = notional({
      instrument: ACME,
      side: 'sell',
      quantity: SHARE,
      price: PRICE,
    })
    const fill = {
      fillId: ref('fil'),
      customerId,
      symbol: 'ACME' as const,
      quantity: SHARE,
      amount: proceeds,
    }
    return [
      ...deposited(customerId, 50_000n),
      ...steps,
      { name: 'sell.locked', journals: [sellLocked(rejected)], owed: after },
      {
        name: 'sell.locked.reverted',
        journals: [sellLocked.revert(rejected)],
        owed: after,
      },
      { name: 'sell.locked', journals: [sellLocked(broken)], owed: after },
      {
        name: 'sell.filled',
        journals: sellFill(fill),
        owed: {
          dollars: after.dollars + usd(proceeds),
          shares: { ACME: SHARE },
        },
      },
      {
        name: 'sell.filled.reverted',
        journals: sellFill.revert(fill),
        owed: after,
      },
      {
        name: 'sell.released',
        journals: [sellReleased(broken)],
        owed: after,
      },
    ]
  },

  // The walks below are the commit points of the order and conversion
  // flows as src/server/orders and src/server/conversions post them:
  // a poll posts its fills and, when the order ends, the release in one
  // transaction, and a failed conversion undoes every step in one.

  'a buy the order flow fills in two polls, the last with the release': (
    customerId
  ) => {
    const all = { dollars: usd(50_000n) }
    const order = { orderId: ref('ord'), customerId, amount: 30_000n }
    // 125.5000 a share is a whole number of cents, so the second fill
    // costs what the first did
    const cost = notional({
      instrument: ACME,
      side: 'buy',
      quantity: SHARE,
      price: PRICE,
    })
    const fillOf = () => ({
      fillId: ref('fil'),
      customerId,
      symbol: 'ACME' as const,
      quantity: SHARE,
      amount: cost,
    })
    const [first, second] = [fillOf(), fillOf()]
    return [
      ...deposited(customerId, 50_000n),
      { name: 'buy.locked', journals: [buyLocked(order)], owed: all },
      {
        name: 'buy.filled, first poll',
        journals: buyFill(first),
        owed: { dollars: all.dollars - usd(cost), shares: { ACME: SHARE } },
      },
      {
        name: 'buy.filled and buy.released, last poll',
        journals: [
          ...buyFill(second),
          buyReleased({ ...order, amount: order.amount - 2n * cost }),
        ],
        owed: {
          dollars: all.dollars - usd(2n * cost),
          shares: { ACME: 2n * SHARE },
        },
      },
    ]
  },

  'a buy the broker rejects, with its whole lock released': (customerId) => {
    const all = { dollars: usd(50_000n) }
    const order = { orderId: ref('ord'), customerId, amount: 30_000n }
    return [
      ...deposited(customerId, 50_000n),
      { name: 'buy.locked', journals: [buyLocked(order)], owed: all },
      { name: 'buy.released', journals: [buyReleased(order)], owed: all },
    ]
  },

  'a sell the order flow fills in part, then cancels, in one poll': (
    customerId
  ) => {
    const { after, steps } = bought(customerId, usd(50_000n))
    const order = {
      orderId: ref('ord'),
      customerId,
      symbol: 'ACME' as const,
      quantity: 2n * SHARE,
    }
    const proceeds = notional({
      instrument: ACME,
      side: 'sell',
      quantity: SHARE,
      price: PRICE,
    })
    const fill = {
      fillId: ref('fil'),
      customerId,
      symbol: 'ACME' as const,
      quantity: SHARE,
      amount: proceeds,
    }
    return [
      ...deposited(customerId, 50_000n),
      ...steps,
      { name: 'sell.locked', journals: [sellLocked(order)], owed: after },
      {
        name: 'sell.filled and sell.released',
        journals: [
          ...sellFill(fill),
          sellReleased({ ...order, quantity: SHARE }),
        ],
        owed: {
          dollars: after.dollars + usd(proceeds),
          shares: { ACME: SHARE },
        },
      },
    ]
  },

  'a sell the broker rejects, with its whole lock released': (customerId) => {
    const { after, steps } = bought(customerId, usd(50_000n))
    const order = {
      orderId: ref('ord'),
      customerId,
      symbol: 'ACME' as const,
      quantity: 2n * SHARE,
    }
    return [
      ...deposited(customerId, 50_000n),
      ...steps,
      { name: 'sell.locked', journals: [sellLocked(order)], owed: after },
      { name: 'sell.released', journals: [sellReleased(order)], owed: after },
    ]
  },

  'a mint that fails on chain, undone by the conversion flow in one commit': (
    customerId
  ) => {
    const mint = {
      conversionId: ref('mint'),
      customerId,
      usdAmount: 40_000n,
    }
    const all = { dollars: usd(50_000n) }
    return [
      ...deposited(customerId, 50_000n),
      { name: 'mint.locked', journals: [mintLocked(mint)], owed: all },
      { name: 'mint.accepted', journals: mintAccepted(mint), owed: all },
      {
        name: 'mint.failed',
        journals: [...mintAccepted.revert(mint), mintLocked.revert(mint)],
        owed: all,
      },
    ]
  },

  'a burn as the conversion flow posts it, reserve and submit together': (
    customerId
  ) => {
    const burn = {
      conversionId: ref('burn'),
      customerId,
      usdAmount: 15_000n,
    }
    const all = { dollars: usd(50_000n) }
    return [
      ...deposited(customerId, 50_000n),
      ...minted(customerId, 40_000n, usd(50_000n)),
      { name: 'burn.locked', journals: [burnLocked(burn)], owed: all },
      {
        name: 'burn.accepted',
        journals: [burnReserved(burn), burnSubmitted(burn)],
        owed: all,
      },
      { name: 'burn.confirmed', journals: [burnConfirmed(burn)], owed: all },
    ]
  },

  'a burn that fails on chain, undone by the conversion flow in one commit': (
    customerId
  ) => {
    const burn = {
      conversionId: ref('burn'),
      customerId,
      usdAmount: 15_000n,
    }
    const all = { dollars: usd(50_000n) }
    return [
      ...deposited(customerId, 50_000n),
      ...minted(customerId, 40_000n, usd(50_000n)),
      { name: 'burn.locked', journals: [burnLocked(burn)], owed: all },
      {
        name: 'burn.accepted',
        journals: [burnReserved(burn), burnSubmitted(burn)],
        owed: all,
      },
      {
        name: 'burn.failed',
        journals: [
          burnSubmitted.revert(burn),
          burnReserved.revert(burn),
          burnLocked.revert(burn),
        ],
        owed: all,
      },
    ]
  },
}

/** Cents in every bucket of one account, in USD. */
async function dollarsAt(code: string): Promise<bigint> {
  const [row] = await t.db
    .select({ total: sql<string>`coalesce(sum(${ledgerBalances.amount}), 0)` })
    .from(ledgerBalances)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerBalances.accountId))
    .where(and(eq(ledgerAccounts.code, code), eq(ledgerBalances.asset, 'USD')))
  return BigInt(row.total)
}

const bankCash = () => dollarsAt('plat:bank')

/**
 * What the platform owes in dollars: every customer's, in every bucket,
 * and the reserve behind the stablecoin. With the broker settled, the
 * bank's cash is exactly this, so a withdrawal is always covered.
 */
async function dollarsOwed(): Promise<bigint> {
  const [customers] = await t.db
    .select({ total: sql<string>`coalesce(sum(${ledgerBalances.amount}), 0)` })
    .from(ledgerBalances)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerBalances.accountId))
    .where(
      and(like(ledgerAccounts.code, 'cust:%'), eq(ledgerBalances.asset, 'USD'))
    )
  return BigInt(customers.total) + (await dollarsAt('plat:reserve'))
}

describe('every flow, through post()', () => {
  it.each(Object.entries(walks))(
    'never shows the customer less than they are owed: %s',
    async (_, steps) => {
      const customer = await createTestCustomer(t)
      const plan = steps(customer.id)

      const { problems, end } = await walk(customer.id, plan)

      expect(problems).toEqual([])
      // And it ends where it should, to the unit
      const owed = plan.at(-1)!.owed
      expect(end.dollars).toBe(owed.dollars)
      expect(end.shares).toEqual(owed.shares ?? {})

      // Nothing is left locked, in any asset
      for (const balance of await customerBalances(t.db, customer.id)) {
        expect(balance.locked, `${balance.asset.code} locked`).toBe(0n)
      }
      // The broker is paid up, and the bank holds what is owed
      expect(await dollarsAt('plat:clearing')).toBe(0n)
      expect(await bankCash()).toBe(await dollarsOwed())
    }
  )

  it('catches a mint whose reserve is posted on its own', async () => {
    const customer = await createTestCustomer(t)
    const mint = {
      conversionId: ref('mint'),
      customerId: customer.id,
      usdAmount: 40_000n,
    }
    const all = { dollars: usd(50_000n) }

    const { problems } = await walk(customer.id, [
      ...deposited(customer.id, 50_000n),
      { name: 'mint.locked', journals: [mintLocked(mint)], owed: all },
      // What mintAccepted exists to prevent
      { name: 'mint.reserved', journals: [mintReserved(mint)], owed: all },
      { name: 'mint.submitted', journals: [mintSubmitted(mint)], owed: all },
    ])

    expect(problems).toEqual([
      `after mint.reserved: dollars: sees ${usd(10_000n)}, owed ${usd(50_000n)}`,
    ])
  })
})
