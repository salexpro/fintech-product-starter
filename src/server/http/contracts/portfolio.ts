import 'server-only'

import { z } from 'zod'

import { defineContract } from '../contract'
import { chartRangeSchema, priceUnavailableProblem } from './market'
import {
  assetSchema,
  customerRequiredProblem,
  decimalAmountSchema,
} from './shared'

/** Dollars that can be below zero, such as what the prices did. */
const signedDollarsSchema = z.string().regex(/^-?(0|[1-9]\d*)\.\d{2}$/)

export const positionSchema = z
  .object({
    asset: assetSchema,
    quantity: decimalAmountSchema.meta({
      description:
        'What counts toward the total: `available`, `locked` and `due` together.',
    }),
    available: decimalAmountSchema.meta({ description: 'Free to use now.' }),
    locked: decimalAmountSchema.meta({
      description:
        'Set aside for a request in flight, such as a withdrawal or an open order. Theirs until it leaves.',
    }),
    due: decimalAmountSchema.meta({
      description:
        'Being delivered, such as stablecoin that is not confirmed on chain. What was paid for it has left already.',
    }),
    pending: decimalAmountSchema.meta({
      description:
        'A deposit that has not arrived. It is in neither `quantity` nor `value`: the bank may still send it back.',
    }),
    price: decimalAmountSchema.nullable().meta({
      description:
        'What one share costs now, in dollars. Null for dollars and the stablecoin, and while there is no price.',
    }),
    priceDayAgo: decimalAmountSchema.nullable().meta({
      description:
        'What one share cost where the chart of a day begins, so the two give the same change.',
    }),
    value: decimalAmountSchema.nullable().meta({
      description:
        'What `quantity` is worth in dollars, rounded down to the cent. Null while there is no price for it.',
    }),
    cost: decimalAmountSchema.nullable().meta({
      description:
        'What the shares held have cost in dollars, at the average cost: a buy adds what it cost, a sale takes its part out at the average, and a position that was sold in full starts again. `value` less this is the gain. Null for what is no share or is not held, and while a fill the ledger has is not recorded yet.',
    }),
    averagePrice: decimalAmountSchema.nullable().meta({
      description: 'What one of those shares has cost. Null when `cost` is.',
    }),
  })
  .meta({ id: 'Position' })

const totalPointSchema = z
  .object({ at: z.iso.datetime(), total: decimalAmountSchema })
  .meta({ id: 'TotalPoint' })

export const getPortfolioContract = defineContract({
  operationId: 'getPortfolio',
  method: 'GET',
  path: '/api/v1/portfolio',
  summary: 'What the customer has in all, in dollars',
  description:
    'Every asset the customer has held, with what it is worth now, and the total of those values. The amounts come from the ledger and the prices from market data. When there is no price for a share the customer holds, its `value` and the `total` are null, and the amounts are still right.',
  tag: 'Balances',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'What the caller has.',
      body: z.object({
        asOf: z.iso.datetime(),
        total: decimalAmountSchema.nullable().meta({
          description:
            'The sum of the values, in dollars. A deposit that has not arrived is not in it.',
        }),
        dayAgo: totalPointSchema.nullable().meta({
          description:
            'The total a day ago, for its change over the day. Null when `total` is, and while there is no price for a share that was held then.',
        }),
        positions: z.array(positionSchema).meta({
          description:
            'Dollars, the stablecoin, then shares. An asset that was held and is now empty stays, with zeros.',
        }),
      }),
    },
  },
  problems: [customerRequiredProblem],
})

export const getPortfolioHistoryContract = defineContract({
  operationId: 'getPortfolioHistory',
  method: 'GET',
  path: '/api/v1/portfolio/history',
  summary: 'What the customer had in all, over time',
  description:
    'The total at whole steps of the clock over the range, oldest first, worked out from the entries of the ledger and the prices of the time. The last is the total of now, the same as `getPortfolio` says at that moment. `moneyIn`, `moneyOut` and `gain` together are the whole change of the total over the range.',
  tag: 'Balances',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {
    query: z.object({ range: chartRangeSchema }),
  },
  responses: {
    200: {
      description: 'The totals.',
      body: z.object({
        range: chartRangeSchema,
        since: z.iso.datetime().nullable().meta({
          description:
            'When the customer first had anything, when that is inside the range. The points begin there, and the total before it was zero. Null for an account that is older than the range.',
        }),
        points: z.array(totalPointSchema).meta({
          description:
            'Empty for a customer who never had anything. An account that was emptied has points of zero.',
        }),
        moneyIn: decimalAmountSchema.meta({
          description:
            'What came in over the range, in dollars: deposits that arrived, and payouts the bank sent back.',
        }),
        moneyOut: decimalAmountSchema.meta({
          description:
            'What left over the range, in dollars: withdrawals, sends and deposits the bank took back. Parts of a cent are added up before they are rounded.',
        }),
        gain: signedDollarsSchema.meta({
          description:
            'What prices did to the total in the range, in dollars. Below zero for a loss. It includes the part of a cent that each trade rounds. Always zero without shares.',
          example: '-12.50',
        }),
      }),
    },
  },
  problems: [customerRequiredProblem, priceUnavailableProblem],
})
