import type { ApiInstrument, ApiOrder, ApiQuote } from './types'

// What the tests around trading have in common: answers in the shape the
// API sends them.

/** An order for two shares of ACME at the broker, with nothing filled. */
export const order = (patch: Partial<ApiOrder> = {}): ApiOrder => ({
  id: '0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2a',
  symbol: 'ACME',
  side: 'buy',
  type: 'market',
  quantity: '2.000000',
  filledQuantity: '0.000000',
  limitPrice: null,
  quotePrice: '128.4000',
  worstPrice: '130.9680',
  lockedAmount: '261.94',
  filledAmount: '0.00',
  state: 'submitted',
  displayState: 'open',
  group: 'open',
  reasonCode: null,
  reason: null,
  cancelRequested: false,
  expiresAt: null,
  createdAt: '2026-03-01T10:00:00.000Z',
  updatedAt: '2026-03-01T10:00:01.000Z',
  version: 2,
  ...patch,
})

/** The same order once it has filled in full. */
export const filled = (patch: Partial<ApiOrder> = {}): ApiOrder =>
  order({
    state: 'filled',
    displayState: 'filled',
    group: 'done',
    filledQuantity: '2.000000',
    filledAmount: '257.00',
    ...patch,
  })

export const quote = (patch: Partial<ApiQuote> = {}): ApiQuote => ({
  symbol: 'ACME',
  price: '128.4000',
  asOf: '2026-03-01T10:00:00.000Z',
  validUntil: '2026-03-01T10:00:15.000Z',
  ...patch,
})

export const instrument = (
  patch: Partial<ApiInstrument> = {}
): ApiInstrument => ({
  symbol: 'ACME',
  name: 'Acme Robotics',
  baseAsset: 'ACME',
  quoteAsset: 'USD',
  priceScale: 4,
  quantityScale: 6,
  quote: quote(),
  ...patch,
})
