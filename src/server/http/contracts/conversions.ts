import 'server-only'

import { z } from 'zod'

import {
  checkConversionSize,
  CONVERSION_DIRECTIONS,
  CONVERSION_DISPLAY_STATES,
  CONVERSION_ERROR_CODES,
  CONVERSION_STATES,
  MAX_CONVERSION_CENTS,
  MIN_CONVERSION_CENTS,
} from '~domain/conversions/conversion'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal, MoneyError, parseDecimal } from '~domain/money/decimal'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'
import {
  customerRequiredProblem,
  decimalAmountSchema,
  ineligibleProblems,
  timelineEntrySchema,
  versionSchema,
} from './shared'

const USD_SCALE = ASSETS.USD.scale
const dollars = (cents: bigint) => `$${formatDecimal(cents, USD_SCALE)}`

/** A dollar amount as a decimal string, read as cents within the limits. */
const usdAmountInputSchema = z
  .string()
  .meta({
    description: `The dollar amount, with at most two decimals, for both directions: ACUSD converts one to one. From ${dollars(MIN_CONVERSION_CENTS)} to ${dollars(MAX_CONVERSION_CENTS)}.`,
    example: '250.00',
  })
  .transform((text, ctx) => {
    try {
      const cents = parseDecimal(text, USD_SCALE)
      switch (checkConversionSize(cents)) {
        case 'ok':
          return cents
        case 'below_minimum':
          ctx.addIssue({
            code: 'custom',
            message: `The smallest conversion is ${dollars(MIN_CONVERSION_CENTS)}`,
          })
          break
        case 'above_maximum':
          ctx.addIssue({
            code: 'custom',
            message: `The largest conversion is ${dollars(MAX_CONVERSION_CENTS)}`,
          })
      }
    } catch (error) {
      if (!(error instanceof MoneyError)) throw error
      ctx.addIssue({ code: 'custom', message: error.message })
    }
    return z.NEVER
  })

export const conversionDirectionSchema = z.enum(CONVERSION_DIRECTIONS).meta({
  id: 'ConversionDirection',
  description:
    '`mint` turns dollars into ACUSD. `burn` turns ACUSD into dollars.',
})

export const conversionSchema = z
  .object({
    id: z.uuid(),
    direction: conversionDirectionSchema,
    from: z.enum(['USD', 'ACUSD']).meta({ description: 'What it takes.' }),
    to: z.enum(['USD', 'ACUSD']).meta({ description: 'What it gives.' }),
    usdAmount: decimalAmountSchema.meta({ description: 'In dollars.' }),
    acusdAmount: decimalAmountSchema.meta({
      description: 'The same amount in ACUSD, with its six decimals.',
    }),
    state: z.enum(CONVERSION_STATES).meta({
      id: 'ConversionState',
      description:
        '`locked`: what it takes is set aside. `submitted`: the issuer accepted it and the chain has not confirmed it. `confirmed` and `failed` are final.',
    }),
    displayState: z.enum(CONVERSION_DISPLAY_STATES).meta({
      id: 'ConversionDisplayState',
      description: 'What to tell the customer.',
    }),
    reasonCode: z.string().nullable().meta({
      description: 'Why it failed, as a stable code.',
    }),
    reason: z.string().nullable().meta({
      description: 'The same, in a sentence for the customer.',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: versionSchema,
  })
  .meta({ id: 'Conversion' })

export const createConversionContract = defineContract({
  operationId: 'createConversion',
  method: 'POST',
  path: '/api/v1/conversions',
  summary: 'Convert between dollars and ACUSD',
  description:
    'Sets aside what the conversion takes and sends it to the issuer in the background. It answers with the conversion `locked`. The new balance shows as pending once the issuer accepts it, and as available once the chain confirms it. Poll the conversion to learn how it ends.',
  tag: 'Conversions',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: 'conversion',
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    body: z.object({
      direction: conversionDirectionSchema,
      amount: usdAmountInputSchema,
    }),
  },
  responses: {
    201: {
      description:
        'The conversion was requested, and what it takes is set aside.',
      body: z.object({ conversion: conversionSchema }),
    },
  },
  problems: [
    customerRequiredProblem,
    ...ineligibleProblems('convert'),
    {
      status: 409,
      code: CONVERSION_ERROR_CODES.insufficient_funds,
      description:
        'The customer does not have that much available of what the conversion takes.',
    },
  ],
})

export const listConversionsContract = defineContract({
  operationId: 'listConversions',
  method: 'GET',
  path: '/api/v1/conversions',
  summary: 'The conversions of the customer, newest first',
  tag: 'Conversions',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {
    query: z.object({
      cursor: z.string().min(1).max(200).optional().meta({
        description: 'The `nextCursor` of the page before.',
      }),
      limit: z.coerce.number().int().min(1).max(100).default(20).meta({
        description: 'Conversions per page, up to 100. 20 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'A page of conversions.',
      body: z.object({
        conversions: z.array(conversionSchema),
        nextCursor: z.string().nullable().meta({
          description: 'Where the next page starts. Null on the last page.',
        }),
      }),
    },
  },
  problems: [customerRequiredProblem],
})

export const getConversionContract = defineContract({
  operationId: 'getConversion',
  method: 'GET',
  path: '/api/v1/conversions/{conversionId}',
  summary: 'One conversion, with its timeline',
  description:
    'Poll this while the conversion is in progress. It also moves waiting work along.',
  tag: 'Conversions',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 240, windowSeconds: 60 },
  request: {
    params: z.object({ conversionId: z.uuid() }),
  },
  responses: {
    200: {
      description: 'The conversion.',
      body: z.object({
        conversion: conversionSchema,
        timeline: z.array(timelineEntrySchema),
      }),
    },
  },
  problems: [
    customerRequiredProblem,
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'The customer has no conversion with this id.',
    },
  ],
})
