import 'server-only'

import { z } from 'zod'

import { HOLD_GATE_REASONS } from '~domain/compliance/gate'
import {
  HOLD_ACTIONS,
  HOLD_ERROR_CODES,
  HOLD_PAST_REJECT_NOTES,
  HOLD_REASONS,
  HOLD_REJECT_NOTES,
  HOLD_RELEASE_NOTES,
  HOLD_STATES,
} from '~domain/compliance/holds'
import {
  COUNTERPARTY_KINDS,
  SCREENING_DIRECTIONS,
  SCREENING_SUBJECTS,
} from '~domain/compliance/screening'
import { CUSTOMER_STATUSES } from '~domain/customers/customer'
import { RECIPIENTS, WALLET_HOLDERS } from '~domain/travel-rule/details'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import {
  actionGateSchemas,
  approvalPendingProblem,
  auditTrailSchema,
  customerNameSchema,
  decimalAmountSchema,
  expectedVersionSchema,
  onlyAskSchema,
  staleRecordProblem,
  pageLimit,
  recordApprovalSchema,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// The screening holds of the ops console. A hold is a movement of money
// that a check flagged, waiting for a person to release or reject it.
// Everything here is for staff: a customer never sees why a movement
// is held, who looked at it or what a provider said.

export const holdStateSchema = z.enum(HOLD_STATES).meta({
  id: 'HoldState',
  description:
    '`open` while it waits for a person, then `released` or `rejected`. A hold is decided once.',
})

/** What the list can be narrowed to: one state, or every decided hold. */
export const HOLD_LIST_FILTERS = [...HOLD_STATES, 'decided'] as const
export type HoldListFilter = (typeof HOLD_LIST_FILTERS)[number]

export const holdReleaseNoteSchema = z.enum(HOLD_RELEASE_NOTES).meta({
  id: 'HoldReleaseNote',
  description: 'Why a person released a hold, from a fixed list.',
})

export const holdRejectNoteSchema = z.enum(HOLD_REJECT_NOTES).meta({
  id: 'HoldRejectNote',
  description: 'Why a person rejected a hold, from a fixed list.',
})

const { actions: holdActionsSchema } = actionGateSchemas({
  name: 'Hold',
  record: 'the hold',
  actions: HOLD_ACTIONS,
  reasons: HOLD_GATE_REASONS,
})

const reasonShape = {
  reason: z.string().meta({
    description:
      'Why it was opened, as a code such as SCREENING_AMOUNT_LIMIT. For staff only.',
  }),
  reasonLabel: z.string().meta({ description: 'The reason in a few words.' }),
}

const holdShape = {
  id: z.string(),
  state: holdStateSchema,
  ...reasonShape,
  subject: z
    .object({ type: z.enum(SCREENING_SUBJECTS), id: z.string() })
    .meta({ description: 'The record that is held, such as a transfer.' }),
  customerId: z.string(),
  direction: z.enum(SCREENING_DIRECTIONS).meta({
    description: '`in` for money coming to the customer, `out` for leaving.',
  }),
  asset: z.string().meta({ description: 'Such as USD or ACUSD.' }),
  amount: decimalAmountSchema,
  counterparty: z
    .object({
      kind: z.enum(COUNTERPARTY_KINDS),
      reference: z.string().meta({
        description: 'Masked: enough to recognise it, never all of it.',
      }),
    })
    .nullable(),
  openedAt: z.iso.datetime(),
  decidedAt: z.iso.datetime().nullable(),
  version: versionSchema,
}

export const holdSummarySchema = z
  .object({ ...holdShape, customerName: customerNameSchema })
  .meta({ id: 'HoldSummary', description: 'A hold, as a list shows it.' })

/** What a person who decides about a hold compares, on every page of it. */
export const holdFindingShape = {
  ...reasonShape,
  details: z.record(z.string(), z.unknown()).meta({
    description:
      'What the house rules and the provider found, through an allow list of codes and plain facts: `rule` and `limit`, and under `provider` its `outcome`, `error`, `matched`, `list`, `score`, `listedAs` and `hits`. Never what the provider said in its own words, or the text of a failed call.',
  }),
  declared: z
    .object({
      heldBy: z.enum(WALLET_HOLDERS),
      providerName: z.string().nullable().meta({
        description:
          'The provider the customer named. Null for a self-hosted wallet and for a provider that is not on the list.',
      }),
      recipient: z.enum(RECIPIENTS),
      recipientName: z.string().nullable().meta({
        description:
          'The other person who receives, for a caller who may decide Travel Rule records. Null for anyone else, when the customer receives it, once the names are deleted, and in the answer of a write.',
      }),
    })
    .meta({ id: 'DeclaredWallet' })
    .nullable()
    .meta({
      description:
        'Whose wallet a send goes to, as the customer said when they added the address. Null for a bank account, for a send from before this was asked, and for a role that does not read Travel Rule records.',
    }),
}

export const holdSchema = z
  .object({
    ...holdShape,
    ...holdFindingShape,
    reasonMeaning: z.string().meta({
      description: 'What the reason means, and what to look at.',
    }),
    providerReference: z.string().nullable().meta({
      description:
        "The screening provider's id for its check. Null when the provider could not check the movement.",
    }),
    customer: z.object({
      id: z.string(),
      userId: z.string(),
      name: z.string().nullable(),
      email: z.string().nullable(),
      businessName: z.string().nullable().meta({
        description:
          'The approved legal name of a business. Null for a person, whose name is above.',
      }),
      status: z.enum(CUSTOMER_STATUSES),
      verified: z.boolean(),
    }),
    decision: z
      .object({
        by: z.object({ id: z.string(), name: z.string().nullable() }),
        at: z.iso.datetime(),
        note: z
          .union([
            holdReleaseNoteSchema,
            holdRejectNoteSchema,
            z.enum(HOLD_PAST_REJECT_NOTES).meta({
              description: 'On a rejection from before. No longer taken.',
            }),
          ])
          .nullable()
          .meta({
            description:
              'Why, from the list of the decision. Null for a release from before one was asked for.',
          }),
        noteLabel: z
          .string()
          .nullable()
          .meta({ description: 'The note in words.' }),
      })
      .nullable()
      .meta({ description: 'Who decided and why. Null while it is open.' }),
    timeline: z.array(timelineEntrySchema).meta({
      description: 'The moves of the hold, oldest first, in words for ops.',
    }),
    actions: holdActionsSchema,
    approval: recordApprovalSchema,
    auditTrail: auditTrailSchema.nullable().meta({
      description:
        "The hold's audit rows, oldest first. Null for a caller whose roles do not read the audit log.",
    }),
  })
  .meta({ id: 'Hold', description: 'A hold, with what ops needs to decide.' })

const holdIdParams = z.object({
  holdId: z.uuid().meta({ description: 'The id of the hold.' }),
})

const notFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description: 'There is no hold with this id.',
}

const decisionProblems: RouteProblem[] = [
  notFound,
  staleRecordProblem,
  {
    status: 409,
    code: HOLD_ERROR_CODES.decided,
    description:
      'The hold was released or rejected already. A hold is decided once, and loading it again does not change that.',
  },
  {
    status: 403,
    code: HOLD_ERROR_CODES.own_customer,
    description:
      "The hold is about the caller's own customer account. Someone else has to decide it.",
  },
]

export const listHoldsContract = defineContract({
  operationId: 'listHolds',
  method: 'GET',
  path: '/api/ops/v1/holds',
  summary: 'Screening holds, a page at a time',
  description:
    'Open holds come oldest first, so the one that has waited longest is on top. Decided holds come newest decision first. A reason narrows the list to the holds opened for it. Pass `nextCursor` back as `cursor` for the next page. A hold about your own customer account is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:holds:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {
    query: z.object({
      state: z.enum(HOLD_LIST_FILTERS).optional().meta({
        description:
          'Which holds: `open` (the default), `released`, `rejected`, or `decided` for both.',
      }),
      reason: z.enum(HOLD_REASONS).optional().meta({
        description:
          'Only the holds opened for this reason, such as SCREENING_AMOUNT_LIMIT. Every reason when left out.',
      }),
      cursor: z.string().min(1).max(200).optional().meta({
        description:
          'The `nextCursor` of the page before, for the same state and reason.',
      }),
      limit: pageLimit({ max: 100 }).meta({
        description: 'Holds per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of holds.',
      body: z.object({
        holds: z.array(holdSummarySchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
})

export const getHoldContract = defineContract({
  operationId: 'getHold',
  method: 'GET',
  path: '/api/ops/v1/holds/{holdId}',
  summary: 'One screening hold',
  description:
    'The movement as it was screened, the customer, the moves of the hold and, for each action, whether the caller may take it now. A hold about your own customer account answers 404, as one that does not exist.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:holds:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params: holdIdParams },
  responses: {
    200: { description: 'The hold.', body: holdSchema },
  },
  problems: [
    {
      ...notFound,
      description:
        'There is no hold with this id, or it is about your own customer account.',
    },
  ],
})

export const releaseHoldContract = defineContract({
  operationId: 'releaseHold',
  method: 'POST',
  path: '/api/ops/v1/holds/{holdId}/release',
  summary: 'Release a screening hold',
  description:
    'Lets the held movement go ahead. Send the `version` you looked at as `expectedVersion`, and why, as a note from the fixed list. Needs a fresh step-up, and is refused for a hold about your own customer account. From the amount of SECOND_APPROVAL_FROM on it changes nothing, files a request for a second person, with the note, and answers 202.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:holds:decide',
  stepUp: 'ops:hold:release',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: holdIdParams,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      note: holdReleaseNoteSchema,
      onlyAsk: onlyAskSchema,
    }),
  },
  responses: {
    200: { description: 'The hold, released.', body: holdSchema },
    202: {
      description: 'Filed for a second person. The hold is still open.',
      body: holdSchema,
    },
  },
  problems: [...decisionProblems, approvalPendingProblem],
})

export const rejectHoldContract = defineContract({
  operationId: 'rejectHold',
  method: 'POST',
  path: '/api/ops/v1/holds/{holdId}/reject',
  summary: 'Reject a screening hold',
  description:
    'Refuses the held movement, and its flow gives back what it set aside. For a confirmed watch list match leave the hold open instead, so that the money stays locked. Send the `version` you looked at as `expectedVersion`, and why, as a note from the fixed list. Refused for a hold about your own customer account.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:holds:decide',
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: holdIdParams,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      note: holdRejectNoteSchema,
    }),
  },
  responses: {
    200: { description: 'The hold, rejected.', body: holdSchema },
  },
  problems: decisionProblems,
})
