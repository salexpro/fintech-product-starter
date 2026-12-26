import 'server-only'

import { z } from 'zod'

import {
  LEVEL_ERROR_CODES,
  LEVEL_GATE_REASONS,
  LEVEL_NOTES,
} from '~domain/limits/level-gate'
import { LIMIT_LEVELS } from '~domain/limits/levels'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import {
  actionGateSchemas,
  approvalPendingProblem,
  customerRequiredProblem,
  decimalAmountSchema,
  recordApprovalSchema,
  roomSchema,
  staleRecordProblem,
} from './shared'

// How much a customer may move over time: for the customer, and for the
// staff who can change it. docs/limits.md has the rules.

const time = z.iso.datetime()

const levelSchema = z.enum(LIMIT_LEVELS).meta({
  id: 'LimitLevel',
  description:
    '`new` for the first 30 days after the checks passed, then `standard`. Staff can put a customer on any level, and `raised` is given in no other way.',
})

const limitUseSchema = z
  .object({ limit: decimalAmountSchema, used: decimalAmountSchema })
  .meta({
    id: 'LimitUse',
    description:
      'A limit in dollars, and how much of it is used. One ACUSD counts as one dollar.',
  })

const windows = {
  day: limitUseSchema.meta({ description: 'The last 24 hours.' }),
  month: limitUseSchema.meta({ description: 'The last 30 days.' }),
}

const limitsShape = {
  level: levelSchema,
  nextLevel: z.object({ level: levelSchema, at: time }).nullable().meta({
    description:
      'What the level turns into by itself, and when. Null for one that stays.',
  }),
  withdrawal: z
    .object({
      ...windows,
      room: z.object({ USD: roomSchema, ACUSD: roomSchema }).meta({
        description:
          'How much of each asset may leave now. What leaves in one is gone from the other.',
      }),
    })
    .meta({ description: 'What leaves, to a bank and on chain together.' }),
  deposit: z
    .object({ ...windows, room: z.object({ USD: roomSchema }) })
    .meta({ description: 'What comes in from a bank.' }),
  held: z
    .object({
      amount: decimalAmountSchema,
      clearAt: time.nullable().meta({
        description:
          'When all of it may leave. Null when nothing is held, or when a part of it waits for no date.',
      }),
      days: z.int().min(0).meta({
        description:
          'How many days a deposit cannot leave after it arrived. 0 when the rule is off.',
      }),
    })
    .meta({
      description:
        'Deposits the bank can still take back, in dollars. They can be traded and converted, and cannot leave.',
    }),
  unsettled: z
    .object({
      amount: decimalAmountSchema,
      settlesAt: time.nullable().meta({
        description: 'When the broker has paid all of it. Null when it has.',
      }),
    })
    .meta({
      description:
        'What shares were sold for and the broker has not paid yet, in dollars. It can be traded and converted, and cannot leave.',
    }),
  recoveryHoldUntil: time.nullable().meta({
    description:
      'Until when nothing leaves, because somebody got back into the account a short while ago. Null when that is over, or never was.',
  }),
}

export const limitsSchema = z.object(limitsShape).meta({
  id: 'Limits',
  description:
    'How much a customer may move, how far it is used, and what may move now.',
})

const { actions: levelActionsSchema } = actionGateSchemas({
  name: 'Level',
  record: 'the limits',
  actions: LIMIT_LEVELS,
  reasons: LEVEL_GATE_REASONS,
})

export const customerLimitsSchema = z
  .object({
    customerId: z.uuid(),
    ...limitsShape,
    set: z
      .object({
        level: levelSchema,
        noteLabel: z.string(),
        by: z.object({ id: z.string(), name: z.string().nullable() }),
        at: time,
      })
      .nullable()
      .meta({
        description:
          'The last change by staff. Null when nobody changed the level, and time decides.',
      }),
    actions: levelActionsSchema.meta({
      description: 'For each level, whether the caller may choose it now.',
    }),
    approval: recordApprovalSchema.meta({
      description:
        'Whether a raise takes a second person, and the one that waits.',
    }),
    version: z.int().min(0).meta({
      description:
        'Goes up by one with each change by staff. 0 before the first. Send it back as `expectedVersion`.',
    }),
  })
  .meta({
    id: 'CustomerLimits',
    description: "A customer's limits, for the staff who can change them.",
  })

export const getLimitsContract = defineContract({
  operationId: 'getLimits',
  method: 'GET',
  path: '/api/v1/me/limits',
  summary: 'How much the customer may move',
  description:
    'The limits for 24 hours and for 30 days with what is used of each, the deposits and sales that cannot leave yet, and how much may move now. The interface shows it under an amount. Every deposit and withdrawal asks again, so this is a hint and never the gate.',
  tag: 'Account',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: { 200: { description: 'The limits.', body: limitsSchema } },
  problems: [customerRequiredProblem],
})

const params = z.object({
  customerId: z.uuid().meta({ description: 'The id of the customer.' }),
})

const notFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description:
    'There is no customer with this id, or it is your own customer account.',
}

export const getCustomerLimitsContract = defineContract({
  operationId: 'getCustomerLimits',
  method: 'GET',
  path: '/api/ops/v1/customers/{customerId}/limits',
  summary: 'The limits of one customer',
  description:
    'What the customer sees of them, who last changed the level and why, and which levels the caller may choose.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:limits:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params },
  responses: {
    200: { description: 'The limits.', body: customerLimitsSchema },
  },
  problems: [notFound],
})

export const changeCustomerLevelContract = defineContract({
  operationId: 'changeCustomerLevel',
  method: 'POST',
  path: '/api/ops/v1/customers/{customerId}/level',
  summary: 'Put a customer on another level of limits',
  description:
    'Counts from the next deposit or withdrawal on. A level that staff set stays until staff change it. Send why, as a note from the fixed list, and the `version` you looked at as `expectedVersion`. Needs a fresh step-up for each one. While SECOND_APPROVAL_FROM is set, `raised` changes nothing, files a request for a second person and answers 202.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:limits:change',
  stepUp: 'ops:limits:change',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params,
    body: z.object({
      to: levelSchema,
      note: z.enum(LEVEL_NOTES).meta({
        id: 'LevelNote',
        description:
          'Why, from a fixed list. One that does not fit the change is answered 422.',
      }),
      expectedVersion: z.int().min(0).meta({
        description:
          'The `version` the limits had when they were loaded, 0 when staff never changed them. If it has changed since, the request is refused with STALE_RECORD.',
      }),
    }),
  },
  responses: {
    200: { description: 'The limits, changed.', body: customerLimitsSchema },
    202: {
      description: 'Filed for a second person. The level is as it was.',
      body: customerLimitsSchema,
    },
  },
  problems: [
    notFound,
    staleRecordProblem,
    approvalPendingProblem,
    {
      status: 409,
      code: LEVEL_ERROR_CODES.unchanged,
      description: 'The customer is on this level already.',
    },
    {
      status: 403,
      code: LEVEL_ERROR_CODES.own_customer,
      description:
        "They are the caller's own limits. Someone else has to change them.",
    },
  ],
})
