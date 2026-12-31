import 'server-only'

import { z } from 'zod'

import { CUSTOMER_KINDS, CUSTOMER_STATUSES } from '~domain/customers/customer'
import { FREEZE_REASONS, UNFREEZE_REASONS } from '~domain/customers/freeze'
import {
  CUSTOMER_GATE_REASONS,
  CUSTOMER_OPS_ACTIONS,
  CUSTOMER_OPS_ERROR_CODES,
} from '~domain/customers/ops-gate'
import {
  CUSTOMER_SEARCH_HINT,
  MAX_CUSTOMER_SEARCH,
} from '~domain/customers/search'
import { CUSTOMER_STATUS_ERROR_CODES } from '~domain/customers/status-change'
import { FREEZE_EFFECTS } from '~domain/customers/under-way'
import { ACTIONS, type Action } from '~domain/eligibility/capabilities'
import { RECOVERY_ERROR_CODES } from '~domain/recovery/recovery'
import { IDENTITY_RECHECKS } from '~domain/recovery/second-factor'
import {
  SECOND_FACTOR_ACTIONS,
  SECOND_FACTOR_GATE_REASONS,
} from '~domain/recovery/second-factor-gate'
import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'
import { WALLET_HOLDERS } from '~domain/travel-rule/details'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import { holdSummarySchema } from './holds'
import { opsConversionSummarySchema, opsOrderSummarySchema } from './ops-orders'
import { opsTransferSummarySchema } from './ops-transfers'
import { positionSchema } from './portfolio'
import {
  actionGateSchemas,
  approvalPendingProblem,
  auditTrailSchema,
  customerNameSchema,
  decimalAmountSchema,
  expectedVersionSchema,
  ineligibleReasonSchema,
  pageLimit,
  recordApprovalSchema,
  staleRecordProblem,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// The customers of the ops console: finding one, everything about one on
// one page, freezing the account and asking to let it go on. The caller's
// own customer record is in no answer, and an action on it is a 404.

const time = z.iso.datetime()
const person = z.object({ id: z.string(), name: z.string().nullable() })

const customerStatusSchema = z.enum(CUSTOMER_STATUSES).meta({
  id: 'CustomerStatus',
  description:
    '`active`, `restricted` for a frozen account, or `closed`. A frozen account can be looked at and moves no money.',
})

export const freezeReasonSchema = z.enum(FREEZE_REASONS).meta({
  id: 'FreezeReason',
  description:
    'Why an account is frozen, from a fixed list. The customer is never told: it may be a case.',
})

export const unfreezeReasonSchema = z.enum(UNFREEZE_REASONS).meta({
  id: 'UnfreezeReason',
  description: 'Why an account is unfrozen, from a fixed list.',
})

const { actions: customerActionsSchema } = actionGateSchemas({
  name: 'Customer',
  record: 'the account',
  actions: CUSTOMER_OPS_ACTIONS,
  reasons: CUSTOMER_GATE_REASONS,
})

const { actions: secondFactorActionsSchema } = actionGateSchemas({
  name: 'SecondFactor',
  record: "the customer's second factor",
  actions: SECOND_FACTOR_ACTIONS,
  reasons: SECOND_FACTOR_GATE_REASONS,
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
  version: versionSchema,
}

export const opsCustomerSummarySchema = z.object(summaryShape).meta({
  id: 'OpsCustomerSummary',
  description: 'A customer, as the list of the ops console shows them.',
})

const freezeOutcomeSchema = z
  .object({
    effect: z.enum(FREEZE_EFFECTS).meta({
      description:
        '`stops`: it does not go out. `left`: it went out before, and cannot be called back. `unknown`: an earlier try may have reached the provider, and a person has to ask. `stays`: it ends in the account.',
    }),
    note: z.string().meta({
      description: 'The same in a sentence, for the account as it is now.',
    }),
    inForce: z.boolean().meta({
      description:
        'True once a freeze has decided it: the account is frozen, or was after the customer asked. False while it only says what a freeze would do.',
    }),
  })
  .meta({
    id: 'FreezeOutcome',
    description: 'What a freeze does to something that is under way.',
  })

/** Said of each part that needs the permission of another screen. */
const partOf = (permission: string) => `Null without \`${permission}\`.`

/** What the shares have cost is for the customer: nothing here turns on it. */
const staffPositionSchema = positionSchema
  .omit({ cost: true, averagePrice: true })
  .meta({ id: 'OpsPosition' })

const underWaySchema = z
  .object({
    transfers: z
      .array(
        z.object({
          transfer: opsTransferSummarySchema,
          freeze: freezeOutcomeSchema,
        })
      )
      .nullable()
      .meta({ description: partOf('ops:transfers:read') }),
    orders: z
      .array(
        z.object({ order: opsOrderSummarySchema, freeze: freezeOutcomeSchema })
      )
      .nullable()
      .meta({ description: partOf('ops:orders:read') }),
    conversions: z
      .array(
        z.object({
          conversion: opsConversionSummarySchema,
          freeze: freezeOutcomeSchema,
        })
      )
      .nullable()
      .meta({ description: partOf('ops:orders:read') }),
  })
  .meta({
    id: 'CustomerUnderWay',
    description:
      'What the customer asked for that has not ended, parked payouts among it, each with what a freeze does to it. The newest first, and 100 of a kind at most.',
  })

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
    frozen: z
      .object({
        at: time,
        reason: z.string().nullable(),
        reasonLabel: z.string().nullable(),
        by: person.nullable().meta({
          description: 'Null when the platform did it by itself.',
        }),
      })
      .nullable()
      .meta({
        description:
          'When, why and by whom the account was frozen. Null for one that is not.',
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
          'What the customer has, by asset, from the ledger. Null while the ledger does not answer: the rest of the page, and a freeze, do not need it.',
      }),
    application: z
      .object({
        type: z.enum(['kyc', 'kyb']),
        id: z.uuid(),
        state: z.string(),
        politicallyExposed: z.boolean().nullable().meta({
          description:
            'Whether the customer says they are politically exposed. Null before they answered, and for a business, whose application says it of each person.',
        }),
      })
      .nullable()
      .meta({
        description:
          'Their latest identity application, or business application. Null when there is none, or without the permission to open it.',
      }),
    underWay: underWaySchema,
    latest: z
      .object({
        transfers: z.array(opsTransferSummarySchema).nullable(),
        orders: z.array(opsOrderSummarySchema).nullable(),
        conversions: z.array(opsConversionSummarySchema).nullable(),
      })
      .meta({
        description:
          'The latest ten of each that has ended, however it did. What has not is in `underWay`. Null without the permission of its own list.',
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
        'The story of the status, oldest first: opened, frozen, unfrozen, closed, each with why and by whom.',
    }),
    approval: recordApprovalSchema.meta({
      description:
        'Unfreezing an account always needs a second person. `pending` is the request that waits.',
    }),
    actions: customerActionsSchema,
    secondFactor: z
      .object({
        approval: recordApprovalSchema,
        actions: secondFactorActionsSchema,
      })
      .meta({
        description:
          'Taking their second factor away, for somebody who has neither the phone nor a backup code. Always needs a second person.',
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

const writeOf = {
  method: 'POST',
  tag: 'Ops',
  auth: 'session',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
} as const

const closed: RouteProblem = {
  status: 409,
  code: CUSTOMER_STATUS_ERROR_CODES.closed,
  description: 'The account is closed, and a closed account stays closed.',
}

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
    'Who they are, what they have, what they may do, what is on its way and what a freeze does to it, and the story of the status. Read at one moment, except for the prices and, with the ledger in TigerBeetle, the balances. Each part that has a screen of its own needs the permission of that screen, and is null without it. Opening it writes an audit row, once an hour for each member of staff.',
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params },
  responses: {
    200: { description: 'The customer.', body: opsCustomerSchema },
  },
  problems: [notFound],
})

export const freezeCustomerContract = defineContract({
  ...writeOf,
  operationId: 'freezeCustomer',
  path: '/api/ops/v1/customers/{customerId}/freeze',
  summary: 'Freeze an account',
  description:
    'One person is enough. Once it is answered, nothing leaves the account: no payout, no order and no conversion is handed to a provider any more. A hand-over that is under way is waited for. It ends every session of the customer, who can sign in again to look, and asks the broker to cancel open orders. It moves no money by itself. Needs a fresh step-up for each account.',
  permission: 'ops:customers:freeze',
  stepUp: 'ops:customer:freeze',
  request: {
    params,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      reason: freezeReasonSchema,
    }),
  },
  responses: {
    200: {
      description:
        'The account is frozen. `underWay` says what stops, and what had left before.',
      body: z.object({
        customer: opsCustomerSummarySchema,
        sessionsEnded: z.int().min(0).meta({
          description: 'How many sessions of the customer were open.',
        }),
        underWay: underWaySchema,
      }),
    },
  },
  problems: [
    notFound,
    staleRecordProblem,
    closed,
    {
      status: 409,
      code: CUSTOMER_OPS_ERROR_CODES.frozen,
      description: 'The account is frozen already.',
    },
  ],
})

export const unfreezeCustomerContract = defineContract({
  ...writeOf,
  operationId: 'unfreezeCustomer',
  path: '/api/ops/v1/customers/{customerId}/unfreeze',
  summary: 'Ask to unfreeze an account',
  description:
    'Files a request for a second person, always, and changes nothing about the account. Once somebody else approves it, the account is active again and its sessions end once more. No payment goes out by that: what was stopped stays parked, and each one waits for a decision of its own.',
  permission: 'ops:customers:unfreeze',
  stepUp: 'ops:customer:unfreeze',
  request: {
    params,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      reason: unfreezeReasonSchema,
    }),
  },
  responses: {
    202: {
      description: 'Filed for a second person. The account is still frozen.',
      body: z.object({
        customer: opsCustomerSummarySchema,
        approvalId: z.uuid().meta({
          description: 'The request that waits.',
        }),
      }),
    },
  },
  problems: [
    notFound,
    staleRecordProblem,
    closed,
    {
      status: 409,
      code: CUSTOMER_OPS_ERROR_CODES.not_frozen,
      description: 'The account is not frozen.',
    },
    approvalPendingProblem,
  ],
})

export const removeSecondFactorContract = defineContract({
  ...writeOf,
  operationId: 'removeSecondFactor',
  path: '/api/ops/v1/customers/{customerId}/second-factor/remove',
  summary: "Ask to take a customer's second factor away",
  description:
    'For somebody who lost the phone and has no backup code, after their identity was checked again. Files a request for a second person, always, and changes nothing. Once somebody else approves it, the authenticator app, the backup codes and the passkeys stop working, every session ends, nothing leaves the account for a day, and the customer is told by mail. The password stays, so staff cannot get in either. The request lapses if the customer gets back in by themselves first.',
  permission: 'ops:second-factor:remove',
  stepUp: 'ops:second-factor:remove',
  request: {
    params,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      checked: z.enum(IDENTITY_RECHECKS).meta({
        id: 'IdentityRecheck',
        description:
          'How the person who asks knows that it is the customer, from a fixed list.',
      }),
    }),
  },
  responses: {
    202: {
      description: 'Filed for a second person. Nothing has changed yet.',
      body: z.object({
        customer: opsCustomerSummarySchema,
        approvalId: z.uuid().meta({
          description: 'The request that waits.',
        }),
      }),
    },
  },
  problems: [
    notFound,
    staleRecordProblem,
    closed,
    {
      status: 409,
      code: RECOVERY_ERROR_CODES.no_second_factor,
      description: 'The customer has no second factor.',
    },
    approvalPendingProblem,
    {
      status: 400,
      code: STEP_UP_ERROR_CODES.not_supported,
      description:
        'The identity provider keeps second factors on its own side.',
    },
  ],
})
