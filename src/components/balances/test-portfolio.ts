import type {
  ApiPortfolio,
  ApiPortfolioHistory,
  ApiPosition,
} from './portfolio-queries'

// What the tests of the home page and of a share have in common: a
// portfolio in the shape the API sends it.

const NOTHING = { locked: '0', due: '0', pending: '0' }
const NO_COST = { cost: null, averagePrice: null }

export const dollars: ApiPosition = {
  ...NOTHING,
  asset: { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 },
  quantity: '1359.50',
  available: '1234.50',
  locked: '125.00',
  price: null,
  priceDayAgo: null,
  value: '1359.50',
  ...NO_COST,
}

export const acusd: ApiPosition = {
  ...NOTHING,
  asset: { code: 'ACUSD', name: 'Acme USD', kind: 'stablecoin', scale: 6 },
  quantity: '50.000000',
  available: '50.000000',
  price: null,
  priceDayAgo: null,
  value: '50.00',
  ...NO_COST,
}

export const acme: ApiPosition = {
  ...NOTHING,
  asset: { code: 'ACME', name: 'Acme Robotics', kind: 'equity', scale: 6 },
  quantity: '2.000000',
  available: '2.000000',
  price: '128.4000',
  priceDayAgo: '127.1500',
  value: '256.80',
  // Bought for $120.10 each: $16.60 more now
  cost: '240.20',
  averagePrice: '120.1000',
}

/** $1,666.30, which is $106.30 more than a day ago. */
export const portfolio = (patch: Partial<ApiPortfolio> = {}): ApiPortfolio => ({
  asOf: '2026-03-01T10:00:00.000Z',
  total: '1666.30',
  dayAgo: { at: '2026-02-28T10:00:00.000Z', total: '1560.00' },
  positions: [dollars, acusd, acme],
  ...patch,
})

/** A customer who never had anything. */
export const nothing: ApiPortfolio = {
  asOf: '2026-03-01T10:00:00.000Z',
  total: '0.00',
  dayAgo: { at: '2026-02-28T10:00:00.000Z', total: '0.00' },
  positions: [],
}

/**
 * A month that began at $1,500.00 and ends at the portfolio above, read in
 * the same moment: $200.00 came in and $40.00 went out.
 */
export const history = (
  patch: Partial<ApiPortfolioHistory> = {}
): ApiPortfolioHistory => ({
  range: '1M',
  since: null,
  points: [
    { at: '2026-01-29T10:00:00.000Z', total: '1500.00' },
    { at: '2026-02-14T10:00:00.000Z', total: '1702.10' },
    { at: '2026-03-01T10:00:00.000Z', total: '1666.30' },
  ],
  moneyIn: '200.00',
  moneyOut: '40.00',
  gain: '6.30',
  ...patch,
})
