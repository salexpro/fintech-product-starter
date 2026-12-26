import 'server-only'

import { customerAccountCode } from '~domain/ledger/accounts'
import {
  chartMoments,
  momentsOf,
  type ChartRange,
} from '~domain/market/history'
import { MARKET_ERROR_CODES, type Quote } from '~domain/market/quote'
import type { AssetCode, InstrumentSymbol } from '~domain/money/assets'
import {
  costOf,
  isShare,
  moneyMoved,
  notRecordedYet,
  positionsOf,
  totalsOver,
  valueInCents,
  type Cost,
  type CostFill,
  type MoneyMoved,
  type OwnedChange,
  type Position,
  type TotalPoint,
} from '~domain/portfolio'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { balances } from '~server/ledger/balances'
import { OrderRefusedError } from '~server/orders/errors'
import { pricesOver, quotesAt } from '~server/orders/quotes'

import { ownedChangesAfter, type OwnedChanges } from './changes'
import { fillsSinceZero } from './fills'

/**
 * What a customer has in all, now and over time. The amounts come from
 * the ledger and the prices from market data, and nothing here is kept:
 * a total of last week is worked out again from the entries since then
 * (src/domain/portfolio/history.ts).
 */

/** What a customer has of one asset, with what it is worth. */
export interface PricedPosition extends Position {
  /** What one share costs now. Null for an asset that has no price. */
  price: bigint | null
  /** What one share cost a day ago, where the chart of a day starts. */
  priceDayAgo: bigint | null
  /** In cents. Null while there is no price to work it out with. */
  value: bigint | null
  /**
   * What the shares have cost, at the average. Null for what is no share or
   * is not held, and while their fills are not all recorded here.
   */
  cost: Cost | null
}

export interface Portfolio {
  asOf: Date
  positions: PricedPosition[]
  /**
   * The values together, in cents. Null while one of them is missing:
   * a part of the total is not shown as the total.
   */
  total: bigint | null
  /**
   * The total a day ago. Null when there is no total now, or no price
   * for a share that was held then.
   */
  dayAgo: TotalPoint | null
}

interface Holdings extends Omit<OwnedChanges, 'recorded'> {
  positions: Position[]
  /** What is owned now, by asset. */
  owned: Map<AssetCode, bigint>
  /** Whether there ever was anything. */
  hadAnything: boolean
  /** The fills behind each share, when they were asked for. */
  fills: Map<AssetCode, CostFill[]>
}

/**
 * What a customer has and what changed since `after`, at one moment.
 *
 * What they have is the balance, and what changed the entries. A total of
 * the past is the balance with the changes taken back, so the two have to
 * agree. The balance is read last. With the ledger in TigerBeetle, which
 * is outside the snapshot, it is then never behind the entries, and what it
 * is ahead of them counts as a change of now.
 */
async function readHoldings(
  db: Db,
  customerId: string,
  {
    after,
    now,
    withFills = false,
  }: { after: Date; now: Date; withFills?: boolean }
): Promise<Holdings> {
  const { entries, fills, held } = await readSnapshot(db, async (tx) => ({
    entries: await ownedChangesAfter(tx, customerId, { after, now }),
    fills: withFills
      ? await fillsSinceZero(tx, customerId)
      : new Map<AssetCode, CostFill[]>(),
    held: await balances(tx, customerAccountCode(customerId)),
  }))
  const positions = positionsOf(held)
  const owned = new Map(positions.map(({ asset, owned }) => [asset, owned]))
  const { recorded, changes, since } = entries
  const ahead = notRecordedYet({ owned, recorded, now })
  return {
    positions,
    owned,
    changes: [...changes, ...ahead],
    since: recorded.size === 0 && ahead.length > 0 ? now : since,
    hadAnything: recorded.size > 0 || ahead.length > 0,
    fills,
  }
}

/** The shares whose price is needed: held now, or held since then. */
function sharesIn(
  positions: readonly Position[],
  changes: readonly OwnedChange[]
): InstrumentSymbol[] {
  const assets = new Set([
    ...positions.filter(({ owned }) => owned !== 0n).map(({ asset }) => asset),
    ...changes.map(({ asset }) => asset),
  ])
  return [...assets].filter(isShare)
}

/**
 * The prices of now. Nobody is asked when there is no share: the total of
 * an account in dollars does not wait for market data.
 */
const quotesFor = async (
  shares: readonly InstrumentSymbol[],
  now: Date
): Promise<Quote[]> => (shares.length > 0 ? quotesAt(shares, now) : [])

/** What a customer has now, and had in all a day ago. */
export async function portfolioOf(
  db: Db,
  customerId: string,
  now: Date
): Promise<Portfolio> {
  const dayAgo = chartMoments('1D', now)!.from
  const { positions, owned, changes, fills } = await readHoldings(
    db,
    customerId,
    { after: dayAgo, now, withFills: true }
  )
  const shares = sharesIn(positions, changes)

  let prices: Map<InstrumentSymbol, { now: bigint; dayAgo: bigint }> | null
  try {
    const at = { from: dayAgo, to: dayAgo, points: 1 }
    const [quotes, past] = await Promise.all([
      quotesFor(shares, now),
      Promise.all(shares.map((symbol) => pricesOver(symbol, at))),
    ])
    prices = new Map(
      quotes.map(({ symbol, price }, index) => [
        symbol,
        { now: price, dayAgo: past[index][0].price },
      ])
    )
  } catch (error) {
    // The dollars are known whatever market data says. They are shown,
    // and the total is not
    if (!isPriceUnavailable(error)) throw error
    prices = null
  }

  const priced = positions.map((position): PricedPosition => {
    const { asset, owned } = position
    if (!isShare(asset)) {
      const value = valueInCents(asset, owned, null)
      return { ...position, price: null, priceDayAgo: null, value, cost: null }
    }
    const price = prices?.get(asset)
    return {
      ...position,
      price: price?.now ?? null,
      priceDayAgo: price?.dayAgo ?? null,
      value:
        owned === 0n
          ? 0n
          : price
            ? valueInCents(asset, owned, price.now)
            : null,
      cost: costOf(owned, fills.get(asset) ?? []),
    }
  })

  const total = priced.reduce<bigint | null>(
    (sum, { value }) => (sum === null || value === null ? null : sum + value),
    0n
  )
  if (total === null || (prices === null && shares.length > 0)) {
    return { asOf: now, positions: priced, total, dayAgo: null }
  }
  const [then] = totalsOver({
    moments: [dayAgo],
    owned,
    changes,
    priceAt: (symbol) => prices!.get(symbol)!.dayAgo,
  })
  return { asOf: now, positions: priced, total, dayAgo: then }
}

const isPriceUnavailable = (error: unknown) =>
  error instanceof OrderRefusedError &&
  error.code === MARKET_ERROR_CODES.price_unavailable

export interface PortfolioHistory extends MoneyMoved {
  range: ChartRange
  /**
   * When the customer first had anything, when that is inside the range.
   * The points begin there.
   */
  since: Date | null
  /** Oldest first, the last one for `now`. Empty for who never had anything. */
  points: TotalPoint[]
  /**
   * What the prices did to the total over the range, in cents: the part
   * of its change that no money in or out explains.
   */
  gain: bigint
}

/**
 * The total over a range. Fails with PRICE_UNAVAILABLE when the past of a
 * share cannot be read: a line with a part missing would be a wrong line.
 */
export async function portfolioHistoryOf(
  db: Db,
  customerId: string,
  range: ChartRange,
  now: Date
): Promise<PortfolioHistory> {
  const { from } = chartMoments(range, now)!
  const { positions, owned, changes, since, hadAnything } = await readHoldings(
    db,
    customerId,
    { after: from, now }
  )
  const moved = moneyMoved({ owned, changes })
  if (!hadAnything) {
    return { range, since: null, points: [], ...moved, gain: 0n }
  }

  const over = chartMoments(range, now, since)
  const past = over ? momentsOf(over).filter((at) => at < now) : []
  const shares = sharesIn(positions, changes)
  const [quotes, history] = await Promise.all([
    quotesFor(shares, now),
    Promise.all(shares.map((symbol) => (over ? pricesOver(symbol, over) : []))),
  ])
  // One price for each moment of the past, and then the one of now
  const prices = new Map(
    shares.map((symbol, index) => [
      symbol,
      [
        ...history[index].slice(0, past.length).map(({ price }) => price),
        quotes[index].price,
      ],
    ])
  )
  const points = totalsOver({
    moments: [...past, now],
    owned,
    changes,
    priceAt: (symbol, index) => prices.get(symbol)![index],
  })
  // Before the first change there was nothing
  const start = since === null ? points[0].total : 0n
  return {
    range,
    since,
    points,
    ...moved,
    gain: points.at(-1)!.total - start - moved.moneyIn + moved.moneyOut,
  }
}
