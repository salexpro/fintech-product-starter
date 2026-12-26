import 'server-only'

import {
  and,
  eq,
  gt,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { z } from 'zod'

import { roomRefusal } from '~domain/limits/copy'
import {
  DAY_MS,
  LEVEL_LIMITS,
  levelAt,
  LIMIT_WINDOWS,
} from '~domain/limits/levels'
import {
  heldDeposits,
  limitUse,
  ROOM_ERROR_CODES,
  roomToDeposit,
  roomToSend,
  unsettledSales,
  type Holdings,
  type Room,
  type RoomFacts,
  type RoomSale,
  type RoomTransfer,
} from '~domain/limits/room'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { usedDollars, type DollarAsset } from '~domain/money/dollars'
import { formatMoney } from '~domain/money/format'
import {
  LONGEST_USUAL_SETTLEMENT,
  usualSettlement,
} from '~domain/orders/settlement'
import { CLOSED_STATES } from '~domain/transfers/states'
import {
  RAIL_ASSETS,
  TRANSFER_ERROR_CODES,
  type TransferAsset,
  type TransferKind,
} from '~domain/transfers/transfer'
import type { Executor, Tx } from '~server/db/client'
import {
  customerLevels,
  customers,
  demoJourneys,
  demoMetaTable,
  orderFills,
  orders,
  transfers,
  type DemoJourneyRecord,
} from '~server/db/schema'
import type { JourneyCaller } from '~server/demo/journeys'
import { demoMode } from '~server/demo/mode'
import type { limitsSchema } from '~server/http/contracts/limits'
import type { roomSchema } from '~server/http/contracts/shared'
import { ApiProblem } from '~server/http/problem'
import { getRouteRuntime } from '~server/http/runtime'
import { customerBalances } from '~server/ledger/balances'
import { isLockOfLostRun } from '~server/ledger/post'
import { recoveryHoldOf } from '~server/recovery/hold'
import { aboutOf, lockJournal, type Transfer } from '~server/transfers/moves'

/**
 * How much a customer may move now, from what the database and the ledger
 * have. The rules are pure, in src/domain/limits/room.ts. This file reads
 * the facts for them and refuses what there is no room for.
 */
export interface RoomContext {
  customerId: string
  now: Date
  /** In demo mode, the browser that asks. */
  journey?: JourneyCaller | null
}

/** Made with the world of the demo, before anybody came. */
const ofTheWorld = sql<boolean>`${transfers.createdAt} <= (
  select coalesce(${demoMetaTable.resetAt}, ${demoMetaTable.seededAt})
    from ${demoMetaTable})`

/** Made by the browser that asks. */
const fromJourney = (
  { id }: typeof transfers | typeof orders,
  recordType: DemoJourneyRecord,
  journey: RoomContext['journey']
) =>
  sql`${id}::text in (
    select ${demoJourneys.recordId} from ${demoJourneys}
     where ${demoJourneys.recordType} = ${recordType}
       and ${demoJourneys.journey} = ${journey?.journey ?? null})`

/**
 * In the demo every visitor is the same Jordan. The limits count what came
 * from the browser that asks and what the world moved, which is the same for
 * everyone. What another visitor moved is left out, or one could use them up
 * for the next.
 */
function ofThisTour(journey: RoomContext['journey']): SQL | undefined {
  if (!demoMode()) return undefined
  return or(ofTheWorld, fromJourney(transfers, 'transfer', journey))
}

/**
 * The sales the broker has not paid for. An order is over within days, so
 * those of the last month are all there can be, and a customer of many years
 * costs no more than a new one.
 *
 * In the demo they are those of the browser that asks. A sale of the world
 * is free to leave, as its deposits are (freeOfHold).
 */
async function salesOf(
  db: Executor,
  { customerId, now, journey }: RoomContext
): Promise<RoomSale[]> {
  const before = (ms: number) => new Date(now.getTime() - ms)
  const fills = await db
    .select({
      amount: orderFills.amount,
      settlesAt: orderFills.settlesAt,
      executedAt: orderFills.executedAt,
    })
    .from(orders)
    .innerJoin(orderFills, eq(orderFills.orderId, orders.id))
    .where(
      and(
        eq(orders.customerId, customerId),
        gt(orders.createdAt, before(LIMIT_WINDOWS.month)),
        eq(orders.side, 'sell'),
        or(
          gt(orderFills.settlesAt, now),
          // The version before this one wrote no day
          and(
            isNull(orderFills.settlesAt),
            gt(orderFills.executedAt, before(LONGEST_USUAL_SETTLEMENT * DAY_MS))
          )
        ),
        demoMode() ? fromJourney(orders, 'order', journey) : undefined
      )
    )
  return fills.map(({ amount, settlesAt, executedAt }) => ({
    amount,
    settlesAt: settlesAt ?? usualSettlement(executedAt),
  }))
}

/**
 * A deposit of the demo's world is free to leave, however young it is. It is
 * the same for every visitor, and none of them made it.
 */
const freeOfHold = ({ kind, settledAt }: RoomTransfer) =>
  kind === 'deposit' && settledAt ? { settledAt: new Date(0) } : {}

/**
 * What the rules look at. The query leaves out transfers that take no room.
 * It decides nothing: the rules look at each one again, to the millisecond.
 *
 * Each part of the condition has an index that ends with the last weeks, so
 * a customer of many years costs no more than a new one.
 */
async function factsFor(
  db: Executor,
  { customerId, now, journey }: RoomContext,
  /** The transfer that is asked about, which takes no room from itself. */
  asked?: Transfer
): Promise<RoomFacts> {
  const holdDays = getRouteRuntime().depositHoldDays
  const [customer] = await db
    .select({
      verifiedAt: customers.verifiedAt,
      setLevel: customerLevels.level,
    })
    .from(customers)
    .leftJoin(customerLevels, eq(customerLevels.customerId, customers.id))
    .where(eq(customers.id, customerId))
  if (!customer) throw new Error(`There is no customer ${customerId}`)

  const isDeposit = eq(transfers.kind, 'deposit')
  const before = (ms: number) => new Date(now.getTime() - ms)
  const rows = await db
    .select({
      kind: transfers.kind,
      asset: sql<TransferAsset>`${transfers.asset}`,
      amount: transfers.amount,
      state: transfers.state,
      parkedFrom: transfers.parkedFrom,
      createdAt: transfers.createdAt,
      settledAt: transfers.settledAt,
      isWorld: demoMode() ? ofTheWorld : sql<boolean>`false`,
    })
    .from(transfers)
    .where(
      and(
        eq(transfers.customerId, customerId),
        asked && ne(transfers.id, asked.id),
        notInArray(transfers.state, [...CLOSED_STATES]),
        or(
          gt(transfers.createdAt, before(LIMIT_WINDOWS.month)),
          // On its way, however long ago it was asked for
          and(isDeposit, isNull(transfers.settledAt)),
          and(isDeposit, gt(transfers.settledAt, before(holdDays * DAY_MS))),
          // Taken back by the bank, and the money was spent
          and(
            eq(transfers.state, 'parked'),
            eq(transfers.parkedFrom, 'settled')
          )
        ),
        ofThisTour(journey)
      )
    )
  return {
    now,
    customer,
    transfers: rows.map(({ isWorld, ...row }) =>
      isWorld ? { ...row, ...freeOfHold(row) } : row
    ),
    sales: await salesOf(db, { customerId, now, journey }),
    holdDays,
    recoveryHoldUntil: await recoveryHoldOf(db, customerId, now),
  }
}

/** What the ledger has. With TigerBeetle that is a question to it. */
async function holdingsOf(db: Executor, customerId: string): Promise<Holdings> {
  const balances = await customerBalances(db, customerId)
  const of = (code: DollarAsset) =>
    balances.find(({ asset }) => asset.code === code)
  return {
    usd: {
      available: of('USD')?.available ?? 0n,
      pending: of('USD')?.pending ?? 0n,
    },
    acusd: { available: of('ACUSD')?.available ?? 0n },
  }
}

/**
 * What may leave in an asset now.
 *
 * In the demo only dollars are held back. Every visitor is the same Jordan,
 * and one of them can spend all there is. What another one deposited or sold
 * would then keep back the ACUSD that their tour sends, although signing in
 * has just added it.
 */
const roomFor = (asset: TransferAsset, facts: RoomFacts, holdings: Holdings) =>
  roomToSend(
    asset,
    demoMode() && asset === 'ACUSD'
      ? { ...facts, holdDays: 0, sales: [] }
      : facts,
    holdings
  )

/** Says that the customer does not have the amount, whoever found out. */
export const notAvailable = (amount: bigint, asset: TransferAsset) =>
  new ApiProblem({
    status: 409,
    code: TRANSFER_ERROR_CODES.insufficient_funds,
    detail: `You do not have ${formatMoney(amount, asset)} available.`,
  })

/** What the customer had before this transfer was set aside. */
function without(transfer: Transfer, { usd, acusd }: Holdings): Holdings {
  const { asset, amount } = transfer
  return {
    usd: { ...usd, available: usd.available + (asset === 'USD' ? amount : 0n) },
    acusd: { available: acusd.available + (asset === 'USD' ? 0n : amount) },
  }
}

/**
 * Refuses a transfer there is no room for. The caller holds the customer's
 * row (lockCustomerMoney) and has written the transfer in this transaction,
 * so the next one that asks counts it.
 *
 * What the customer has is read here and may be less by the time the ledger
 * sets it aside, since an order can take it meanwhile. Then the ledger
 * refuses.
 *
 * With the ledger in TigerBeetle, a request that was lost has left its lock
 * there, and comes again under its key. The money that is missing then is its
 * own. So nothing is refused before the ledger was asked for that.
 *
 * @throws ApiProblem 409 LIMIT_REACHED, DEPOSIT_NOT_CLEARED, SALE_NOT_SETTLED
 * or RECOVERY_HOLD, with the room there is, and 409 INSUFFICIENT_FUNDS for
 * more than the customer has
 */
export async function requireRoom(
  tx: Tx,
  context: RoomContext & { transfer: Transfer }
): Promise<void> {
  const { transfer, now } = context
  const { kind, amount } = transfer
  const asset = RAIL_ASSETS[transfer.rail]
  const facts = await factsFor(tx, context, transfer)
  let room: Room
  let held = 0n
  if (kind === 'deposit') {
    room = roomToDeposit(facts)
  } else {
    let holdings = await holdingsOf(tx, context.customerId)
    room = roomFor(asset, facts, holdings)
    if (
      amount > room.now &&
      (await isLockOfLostRun(tx, aboutOf(transfer), lockJournal(transfer)))
    ) {
      holdings = without(transfer, holdings)
      room = roomFor(asset, facts, holdings)
    }
    const { available } = asset === 'USD' ? holdings.usd : holdings.acusd
    if (amount > available) throw notAvailable(amount, asset)
    held = heldDeposits(facts, holdings).amount
  }
  if (amount <= room.now) return

  const { level } = levelAt(facts.customer, now)
  throw new ApiProblem({
    status: 409,
    code:
      room.stop === 'DEPOSIT_NOT_CLEARED' ||
      room.stop === 'SALE_NOT_SETTLED' ||
      room.stop === 'RECOVERY_HOLD'
        ? room.stop
        : ROOM_ERROR_CODES.limit_reached,
    detail: roomRefusal({
      kind,
      asset,
      room,
      limits: LEVEL_LIMITS[level][kind],
      held,
      unsettled: unsettledSales(facts).amount,
      now,
      timeZone: 'UTC',
    }),
    room: roomBody(room, asset),
  })
}

/** The room as the API sends it. */
const roomBody = (
  { now, stop, next }: Room,
  asset: TransferAsset
): z.input<typeof roomSchema> => ({
  now: formatDecimal(now, ASSETS[asset].scale),
  stop,
  next: next && {
    at: next.at.toISOString(),
    more: formatDecimal(next.more, ASSETS[asset].scale),
  },
})

/** The limits of a customer, how far each is used, and the room. */
export async function limitsOf(
  db: Executor,
  context: RoomContext
): Promise<z.input<typeof limitsSchema>> {
  const facts = await factsFor(db, context)
  const holdings = await holdingsOf(db, context.customerId)
  const { level, next } = levelAt(facts.customer, facts.now)
  const held = heldDeposits(facts, holdings)
  const unsettled = unsettledSales(facts)
  const usageOf = (kind: TransferKind) => {
    const [day, month] = (['day', 'month'] as const).map((window) => {
      const { limit, used } = limitUse(kind, window, facts)
      return { limit: usedDollars(limit), used: usedDollars(used) }
    })
    return { day, month }
  }
  return {
    level,
    nextLevel: next && { level: next.level, at: next.at.toISOString() },
    withdrawal: {
      ...usageOf('withdrawal'),
      room: {
        USD: roomBody(roomFor('USD', facts, holdings), 'USD'),
        ACUSD: roomBody(roomFor('ACUSD', facts, holdings), 'ACUSD'),
      },
    },
    deposit: {
      ...usageOf('deposit'),
      room: { USD: roomBody(roomToDeposit(facts), 'USD') },
    },
    held: {
      amount: usedDollars(held.amount),
      clearAt: held.clearAt?.toISOString() ?? null,
      days: facts.holdDays,
    },
    unsettled: {
      amount: usedDollars(unsettled.amount),
      settlesAt: unsettled.settlesAt?.toISOString() ?? null,
    },
    recoveryHoldUntil: facts.recoveryHoldUntil?.toISOString() ?? null,
  }
}
