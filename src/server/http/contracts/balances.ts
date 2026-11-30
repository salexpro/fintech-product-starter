import 'server-only'

import { z } from 'zod'

import { defineContract } from '../contract'
import {
  assetSchema,
  customerRequiredProblem,
  decimalAmountSchema,
} from './shared'

const balanceSchema = z
  .object({
    asset: assetSchema,
    available: decimalAmountSchema.meta({
      description: 'Free to use now.',
    }),
    pending: decimalAmountSchema.meta({
      description:
        'On its way to the customer and not final, such as a deposit that has not settled or stablecoin that is not confirmed on chain. It cannot be spent yet.',
    }),
    locked: decimalAmountSchema.meta({
      description:
        'Set aside for a request of the customer that is in flight, such as a withdrawal or an open order.',
    }),
  })
  .meta({ id: 'Balance' })

export const listBalancesContract = defineContract({
  operationId: 'listBalances',
  method: 'GET',
  path: '/api/v1/balances',
  summary: 'What the customer holds, by asset',
  description:
    'One entry per asset, in the order dollars, the stablecoin, then shares. The three amounts come straight from the ledger and are never estimated. Only assets the customer has held are listed: one that was held and is now empty stays, with zeros, and an asset that was never held is left out. A customer who has held nothing gets an empty list.',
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
      description: 'The balances of the caller.',
      body: z.object({ balances: z.array(balanceSchema) }),
    },
  },
  problems: [customerRequiredProblem],
})
