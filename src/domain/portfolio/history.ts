import type { AssetCode, InstrumentSymbol } from '../money/assets'
import { isShare, valueInCents } from './value'

/** An amount of each asset, in minor units. */
export type Amounts = ReadonlyMap<AssetCode, bigint>

/**
 * What a customer's total was, worked out from the ledger and the
 * prices of the time.
 *
 * Nothing keeps a total of the past. The ledger keeps every change to
 * what a customer owns, with its date. So a total of last week is what
 * they own now, with every change since then taken back, at the prices
 * of last week. The line on the chart can then never disagree with the
 * total it ends at, or with the movements under it.
 */

/** A change to what a customer owns of one asset. */
export interface OwnedChange {
  at: Date
  asset: AssetCode
  /** In minor units. Below zero when the asset left. */
  amount: bigint
  /**
   * Whether it crossed the edge of the platform: a deposit that arrived,
   * a withdrawal that left. A trade or a conversion turns one asset into
   * another and does not.
   */
  isExternal: boolean
}

export interface TotalPoint {
  at: Date
  /** In cents. */
  total: bigint
}

export interface TotalsInput {
  /** The moments to give a total for, oldest first. */
  moments: readonly Date[]
  /** What is owned now, by asset, in minor units. */
  owned: Amounts
  /** Every change after the first of the moments, in any order. */
  changes: readonly OwnedChange[]
  /** The price of a share at the moment with this index. */
  priceAt: (symbol: InstrumentSymbol, index: number) => bigint
}

/** The total at each of the moments, in cents. */
export function totalsOver(input: TotalsInput): TotalPoint[] {
  const { moments, priceAt } = input
  const owned = new Map(input.owned)
  const newestFirst = [...input.changes].sort(
    (a, b) => b.at.getTime() - a.at.getTime()
  )
  let next = 0
  const totals: TotalPoint[] = []
  for (let index = moments.length - 1; index >= 0; index -= 1) {
    const at = moments[index]
    // Take back what changed after this moment
    while (next < newestFirst.length && newestFirst[next].at > at) {
      const { asset, amount } = newestFirst[next]
      owned.set(asset, (owned.get(asset) ?? 0n) - amount)
      next += 1
    }
    let total = 0n
    for (const [asset, amount] of owned) {
      if (amount === 0n) continue
      const price = isShare(asset) ? priceAt(asset, index) : null
      total += valueInCents(asset, amount, price)
    }
    // With TigerBeetle a lost step can date money after what was bought with
    // it. For the moments between, it was less than nothing, which nobody has
    totals.push({ at, total: total < 0n ? 0n : total })
  }
  return totals.reverse()
}

/**
 * What a balance has and no entry explains yet, as changes of `now`.
 *
 * With the ledger in TigerBeetle a balance can be ahead of the entries in
 * Postgres: for the moment before a commit, or until a step that was lost
 * has run again (docs/ledger-tigerbeetle.md). It counts from now on. So the
 * line still ends at the total, and the past is not moved by money that
 * was not there. In Postgres the two change together, and this is empty.
 *
 * What it was is not known before its entry is there. A share among it is
 * a trade, and dollars for as much ACUSD a conversion. The rest came in or
 * left.
 */
export function notRecordedYet(input: {
  owned: Amounts
  /** What the entries of each asset come to. */
  recorded: Amounts
  now: Date
}): OwnedChange[] {
  const { owned, recorded, now } = input
  const missing = [...new Set([...owned.keys(), ...recorded.keys()])]
    .map((asset) => ({
      asset,
      amount: (owned.get(asset) ?? 0n) - (recorded.get(asset) ?? 0n),
    }))
    .filter(({ amount }) => amount !== 0n)
  const isExchange =
    missing.some(({ asset }) => isShare(asset)) ||
    missing.reduce(
      (sum, { asset, amount }) => sum + valueInCents(asset, amount, null),
      0n
    ) === 0n
  return missing.map((change) => ({
    ...change,
    at: now,
    isExternal: !isExchange,
  }))
}

/** Dollars that came in and went out, in cents, both zero or more. */
export interface MoneyMoved {
  moneyIn: bigint
  moneyOut: bigint
}

/**
 * What came in and went out with these changes. Only what crossed the
 * edge of the platform: a trade moves no money in or out.
 *
 * It is what they did to the total, to the cent. ACUSD has parts of a
 * cent, so its amounts are added up before they are rounded, and what
 * the rounding takes is on the side of the money. So the prices are never
 * said to have moved an account that has no shares.
 */
export function moneyMoved(input: {
  /** What is owned after the last of the changes, by asset. */
  owned: Amounts
  changes: readonly OwnedChange[]
}): MoneyMoved {
  const moved: MoneyMoved = { moneyIn: 0n, moneyOut: 0n }
  for (const asset of new Set(input.changes.map((change) => change.asset))) {
    // Nothing brings shares in from outside or sends them there
    if (isShare(asset)) continue
    const worth = (amount: bigint) => valueInCents(asset, amount, null)
    const sum = { all: 0n, inside: 0n, arrived: 0n }
    for (const change of input.changes) {
      if (change.asset !== asset) continue
      sum.all += change.amount
      if (!change.isExternal) sum.inside += change.amount
      else if (change.amount > 0n) sum.arrived += change.amount
    }
    const after = input.owned.get(asset) ?? 0n
    // Trades and conversions are in whole cents, so this part is exact
    const net = worth(after) - worth(after - sum.all) - worth(sum.inside)
    const arrived = worth(sum.arrived)
    // Two parts of a cent that came in can make one more than each alone
    const came = net > arrived ? net : arrived
    moved.moneyIn += came
    moved.moneyOut += came - net
  }
  return moved
}
