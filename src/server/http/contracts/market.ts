import 'server-only'

import { z } from 'zod'

import { MARKET_ERROR_CODES } from '~domain/market/quote'
import { INSTRUMENTS, type InstrumentSymbol } from '~domain/money/assets'

import type { RouteProblem } from '../contract'
import { defineContract } from '../contract'
import { decimalAmountSchema } from './shared'

const SYMBOLS = Object.keys(INSTRUMENTS) as [
  InstrumentSymbol,
  ...InstrumentSymbol[],
]

export const instrumentSymbolSchema = z.enum(SYMBOLS).meta({
  id: 'InstrumentSymbol',
  description: 'The symbol of an instrument the product trades.',
})

export const quoteSchema = z
  .object({
    symbol: instrumentSymbolSchema,
    price: decimalAmountSchema.meta({
      description:
        'What one whole share costs, in dollars, with the four decimals of a price. Buying and selling use the same price: the demo has no spread.',
    }),
    asOf: z.iso
      .datetime()
      .meta({ description: 'The moment the price is for.' }),
    validUntil: z.iso.datetime().meta({
      description: 'When to ask again: the price may have changed by then.',
    }),
  })
  .meta({ id: 'Quote' })

export const instrumentSchema = z
  .object({
    symbol: instrumentSymbolSchema,
    name: z.string(),
    baseAsset: z.string().meta({ description: 'The asset bought and sold.' }),
    quoteAsset: z
      .string()
      .meta({ description: 'The asset prices are quoted in.' }),
    priceScale: z.int().min(0).max(18).meta({
      description: 'Decimal places of a price.',
    }),
    quantityScale: z.int().min(0).max(18).meta({
      description:
        'Decimal places of a quantity. Shares can be bought in parts down to this.',
    }),
    quote: quoteSchema,
  })
  .meta({ id: 'Instrument' })

/** For the `problems` of a route that needs a price. */
export const priceUnavailableProblem: RouteProblem = {
  status: 503,
  code: MARKET_ERROR_CODES.price_unavailable,
  description:
    'The market data provider gave no price. Nothing was changed. Try again after `retryAfterSeconds`.',
}

export const listInstrumentsContract = defineContract({
  operationId: 'listInstruments',
  method: 'GET',
  path: '/api/v1/instruments',
  summary: 'The instruments the product trades, with their prices now',
  description:
    'Every instrument with its current quote. The prices in the demo are simulated: the same instrument at the same moment always has the same price.',
  tag: 'Trading',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'Every instrument, by symbol.',
      body: z.object({ instruments: z.array(instrumentSchema) }),
    },
  },
  problems: [priceUnavailableProblem],
})

export const getQuoteContract = defineContract({
  operationId: 'getQuote',
  method: 'GET',
  path: '/api/v1/instruments/{symbol}/quote',
  summary: 'What one instrument costs now',
  description:
    'The price of one whole share right now, and when to ask again. An order is priced again when it is placed, so this is for showing.',
  tag: 'Trading',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 240, windowSeconds: 60 },
  request: {
    params: z.object({ symbol: instrumentSymbolSchema }),
  },
  responses: {
    200: { description: 'The quote.', body: quoteSchema },
  },
  problems: [priceUnavailableProblem],
})
