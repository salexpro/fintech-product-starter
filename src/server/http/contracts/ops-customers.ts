import 'server-only'

import { z } from 'zod'

import { CUSTOMER_KINDS, CUSTOMER_STATUSES } from '~domain/customers/customer'
import {
  CUSTOMER_SEARCH_HINT,
  MAX_CUSTOMER_SEARCH,
} from '~domain/customers/search'
import { ACTIONS, type Action } from '~domain/eligibility/capabilities'
import { WALLET_HOLDERS } from '~domain/travel-rule/details'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import { holdSummarySchema } from './holds'
import { opsConversionSummarySchema, opsOrderSummarySchema } from './ops-orders'
import { opsTransferSummarySchema } from './ops-transfers'
import { positionSchema } from './portfolio'
import {
  auditTrailSchema,
  customerNameSchema,
  decimalAmountSchema,
  ineligibleReasonSchema,
  pageLimit,
  timelineEntrySchema,
} from './shared'

// The customers of the ops console: finding one, everything about one on
// one page. The caller's own customer record is in no answer.

const time = z.iso.datetime()

const customerStatusSchema = z.enum(CUSTOMER_STATUSES).meta({
  id: 'CustomerStatus',
  description:
    '`active`, `restricted` for a frozen account, or `closed`. A frozen account can be looked at and moves no money.',
})

const summaryShape = {
  id: z.uuid(),
  kind: z.enum(CUSTOMER_KINDS),
  status: customerStatusSchema,
  name: customerNameSchema,
  email: z.string().nullable().meta({
    description: 'The address the person signs in with.',
  }),
  verifiedAt: time.nullable().meta({
    description: 'When the identity checks passed. Null until they do.',
  }),
  createdAt: time,
}

export const opsCustomerSummarySchema = z.object(summaryShape).meta({
  id: 'OpsCustomerSummary',
  description: 'A customer, as the list of the ops console shows them.',
})

/** Said of each part that needs the permission of another screen. */
const partOf = (permission: string) => `Null without \`${permission}\`.`

/** What the shares have cost is for the customer: nothing here turns on it. */
const staffPositionSchema = positionSchema
  .omit({ cost: true, averagePrice: true })
  .meta({ id: 'OpsPosition' })

const capabilitySchema = z
  .discriminatedUnion('allowed', [
    z.object({ allowed: z.literal(true) }),
    z.object({
      allowed: z.literal(false),
      reason: ineligibleReasonSchema,
      label: z.string().meta({ description: 'The reason in words for staff.' }),
    }),
  ])
  .meta({ id: 'OpsCustomerCapability' })

export const opsCustomerSchema = z
  .object({
    ...summaryShape,
    user: z
      .object({
        id: z.string(),
        name: z.string().nullable(),
        secondFactor: z.boolean().meta({
          description: 'Whether an authenticator app is set up.',
        }),
      })
      .meta({
        description:
          'The person who signs in. For a business this is not what the customer is called.',
      }),
    capabilities: z
      .object(
        Object.fromEntries(
          ACTIONS.map((action) => [action, capabilitySchema])
        ) as Record<Action, typeof capabilitySchema>
      )
      .meta({
        description:
          'What the customer may do now, by the rules their own app asks.',
      }),
    money: z
      .object({
        asOf: time,
        total: decimalAmountSchema.nullable().meta({
          description:
            'What it is all worth in dollars. A deposit that has not arrived is not in it. Null while there is no price for a share they hold.',
        }),
        positions: z.array(staffPositionSchema),
      })
      .nullable()
      .meta({
        description:
          'What the customer has, by asset, from the ledger. Null while the ledger does not answer: the rest of the page does not need it.',
      }),
    application: z
      .object({
        type: z.enum(['kyc', 'kyb']),
        id: z.uuid(),
        state: z.string(),
      })
      .nullable()
      .meta({
        description:
          'Their latest identity application, or business application. Null when there is none, or without the permission to open it.',
      }),
    latest: z
      .object({
        transfers: z.array(opsTransferSummarySchema).nullable(),
        orders: z.array(opsOrderSummarySchema).nullable(),
        conversions: z.array(opsConversionSummarySchema).nullable(),
      })
      .meta({
        description:
          'The latest ten of each, whatever became of them. Null without the permission of its own list.',
      }),
    holds: z
      .array(holdSummarySchema)
      .nullable()
      .meta({
        description: `The open screening holds, oldest first. ${partOf('ops:holds:read')}`,
      }),
    addresses: z
      .array(
        z.object({
          id: z.uuid(),
          label: z.string(),
          address: z.string().meta({
            description: 'Masked: enough to recognise it, never all of it.',
          }),
          heldBy: z.enum(WALLET_HOLDERS).nullable(),
          providerName: z.string().nullable(),
          usable: z.boolean(),
          usableAfter: time,
          addedAt: time,
        })
      )
      .nullable()
      .meta({
        description: `The addresses they can send to, the newest first. ${partOf('ops:transfers:read')}`,
      }),
    timeline: z.array(timelineEntrySchema).meta({
      description:
        'The story of the status, oldest first, each step with why and by whom.',
    }),
    auditTrail: auditTrailSchema.nullable().meta({
      description: `The audit rows about the customer, oldest first. ${partOf('ops:audit:read')}`,
    }),
  })
  .meta({
    id: 'OpsCustomer',
    description: 'One customer as a whole, with what staff may do about them.',
  })

const params = z.object({
  customerId: z.uuid().meta({ description: 'The id of the customer.' }),
})

const notFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description: 'There is no customer with this id, or it is your own account.',
}

const readOf = {
  method: 'GET',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:customers:read',
  stepUp: null,
  idempotent: false,
  resource: null,
} as const

export const listOpsCustomersContract = defineContract({
  ...readOf,
  operationId: 'listOpsCustomers',
  path: '/api/ops/v1/customers',
  summary: 'Every customer, the newest first',
  description:
    'A page of customers and the cursor of the next one. Your own customer record is never listed. To find one, use searchOpsCustomers.',
  rateLimit: { limit: 60, windowSeconds: 60 },
  request: {
    query: z.object({
      status: customerStatusSchema.optional().meta({
        description: 'Only customers with this status.',
      }),
      cursor: z.string().min(1).max(200).optional().meta({
        description: 'The `nextCursor` of the page before.',
      }),
      limit: pageLimit({ max: 100 }).meta({
        description: 'Customers per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of customers.',
      body: z.object({
        customers: z.array(opsCustomerSummarySchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
})

export const searchOpsCustomersContract = defineContract({
  ...readOf,
  method: 'POST',
  readsOnly: true,
  operationId: 'searchOpsCustomers',
  path: '/api/ops/v1/customers/search',
  summary: 'Find a customer',
  description:
    'The customer with this id or this whole email address, or those with a part of the name that starts with each word typed, by name. Your own customer record is never found. It changes nothing: it is a POST so that a name or an email address is in the body, and not in a URL, which servers and browsers keep.',
  rateLimit: { limit: 60, windowSeconds: 60 },
  request: {
    body: z.object({
      search: z
        .string()
        .max(MAX_CUSTOMER_SEARCH)
        .meta({ description: CUSTOMER_SEARCH_HINT }),
      status: customerStatusSchema.optional().meta({
        description: 'Only customers with this status.',
      }),
      limit: z.int().min(1).max(100).optional().meta({
        description: 'The most to send, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'The customers that match, by name.',
      body: z.object({
        customers: z.array(opsCustomerSummarySchema),
        truncated: z.boolean().meta({
          description:
            'True when more match than were sent. More letters of the name find fewer.',
        }),
      }),
    },
  },
})

export const getOpsCustomerContract = defineContract({
  ...readOf,
  operationId: 'getOpsCustomer',
  path: '/api/ops/v1/customers/{customerId}',
  summary: 'One customer as a whole',
  description:
    'Who they are, what they have, what they may do, and the story of the status. Read at one moment, except for the prices and, with the ledger in TigerBeetle, the balances. Each part that has a screen of its own needs the permission of that screen, and is null without it. Opening it writes an audit row, once an hour for each member of staff.',
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params },
  responses: {
    200: { description: 'The customer.', body: opsCustomerSchema },
  },
  problems: [notFound],
})
