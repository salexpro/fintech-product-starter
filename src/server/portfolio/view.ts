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

function positionView(position: PricedPosition) {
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
    cost: orNull(position.cost && position.cost.total, dollars),
    averagePrice: orNull(position.cost && position.cost.averagePrice, price),
  }
}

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
