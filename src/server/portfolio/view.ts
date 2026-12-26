import 'server-only'

import { ASSETS, getAsset, PRICE_SCALE } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { TotalPoint } from '~domain/portfolio'

import type { Portfolio, PortfolioHistory, PricedPosition } from './portfolio'

const dollars = (cents: bigint) => formatDecimal(cents, ASSETS.USD.scale)
const orNull = <T>(value: bigint | null, write: (value: bigint) => T) =>
  value === null ? null : write(value)

const pointView = ({ at, total }: TotalPoint) => ({
  at: at.toISOString(),
  total: dollars(total),
})

/** What is held of one asset, and what it is worth. */
export type Holding = Omit<PricedPosition, 'cost'>

function holdingView(position: Holding) {
  const { code, name, kind, scale } = getAsset(position.asset)
  const amount = (units: bigint) => formatDecimal(units, scale)
  const price = (units: bigint) => formatDecimal(units, PRICE_SCALE)
  return {
    asset: { code, name, kind, scale },
    quantity: amount(position.owned),
    available: amount(position.available),
    locked: amount(position.locked),
    due: amount(position.due),
    pending: amount(position.pending),
    price: orNull(position.price, price),
    priceDayAgo: orNull(position.priceDayAgo, price),
    value: orNull(position.value, dollars),
  }
}

const positionView = (position: PricedPosition) => ({
  ...holdingView(position),
  cost: orNull(position.cost && position.cost.total, dollars),
  averagePrice: orNull(position.cost && position.cost.averagePrice, (units) =>
    formatDecimal(units, PRICE_SCALE)
  ),
})

/** What somebody has, as staff see it. What it has cost is not worked out. */
export const holdingsView = (input: {
  asOf: Date
  total: bigint | null
  positions: readonly Holding[]
}) => ({
  asOf: input.asOf.toISOString(),
  total: orNull(input.total, dollars),
  positions: input.positions.map(holdingView),
})

/** A portfolio as the API sends it: bigints as decimal strings. */
export function portfolioView(portfolio: Portfolio) {
  return {
    asOf: portfolio.asOf.toISOString(),
    total: orNull(portfolio.total, dollars),
    dayAgo: portfolio.dayAgo && pointView(portfolio.dayAgo),
    positions: portfolio.positions.map(positionView),
  }
}

export function portfolioHistoryView(history: PortfolioHistory) {
  return {
    range: history.range,
    since: history.since?.toISOString() ?? null,
    points: history.points.map(pointView),
    moneyIn: dollars(history.moneyIn),
    moneyOut: dollars(history.moneyOut),
    gain: dollars(history.gain),
  }
}
