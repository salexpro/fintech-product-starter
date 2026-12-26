import 'server-only'

import { z } from 'zod'

import { CUSTOMER_KINDS, CUSTOMER_STATUSES } from '~domain/customers/customer'
import { TRANSFER_STATES, type TransferState } from '~domain/transfers/states'
import { RECIPIENTS, WALLET_HOLDERS } from '~domain/travel-rule/details'
import {
  TRAVEL_RULE_ACTIONS,
  TRAVEL_RULE_APPROVE_NOTES,
  TRAVEL_RULE_ERROR_CODES,
  TRAVEL_RULE_GATE_REASONS,
  TRAVEL_RULE_REJECT_NOTES,
} from '~domain/travel-rule/ops-gate'
import {
  TRAVEL_RULE_DECLINE_REASONS,
  TRAVEL_RULE_METHODS,
  TRAVEL_RULE_REVIEW_REASONS,
  TRAVEL_RULE_STATES,
} from '~domain/travel-rule/record'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import {
  actionGateSchemas,
  approvalPendingProblem,
  auditTrailSchema,
  decimalAmountSchema,
  expectedVersionSchema,
  onlyAskSchema,
  ledgerAheadProblem,
  pageLimit,
  recordApprovalSchema,
  staleRecordProblem,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// The Travel Rule records of the ops console: one per send of ACUSD to
// an outside address, and the ones that wait for a person. Everything
// here is for staff. The customer of a send in review reads that it is
// processing, and never that someone looks.

const stateSchema = z.enum(TRAVEL_RULE_STATES).meta({
  id: 'TravelRuleState',
  description:
    '`recorded` with the send, `sent` while the provider on the other side has the details, `in_review` while a person has to look. The send goes out once it is `satisfied`. `declined` and `cancelled` end it.',
})

/** What the list can be narrowed to: one state, or every record. */
export const TRAVEL_RULE_LIST_FILTERS = [...TRAVEL_RULE_STATES, 'all'] as const
export type TravelRuleListFilter = (typeof TRAVEL_RULE_LIST_FILTERS)[number]

const approveNoteSchema = z.enum(TRAVEL_RULE_APPROVE_NOTES).meta({
  id: 'TravelRuleApproveNote',
  description:
    'How the duty was met, from a fixed list. There is no note for sending without it.',
})

const rejectNoteSchema = z.enum(TRAVEL_RULE_REJECT_NOTES).meta({
  id: 'TravelRuleRejectNote',
  description: 'Why a person rejected a send, from a fixed list.',
})

const { actions: actionsSchema } = actionGateSchemas({
  name: 'TravelRule',
  record: 'the record',
  actions: TRAVEL_RULE_ACTIONS,
  reasons: TRAVEL_RULE_GATE_REASONS,
})

const summaryShape = {
  transferId: z.uuid().meta({
    description: 'The send it is about. A record has no id of its own.',
  }),
  state: stateSchema,
  customerId: z.uuid(),
  asset: z.string(),
  amount: decimalAmountSchema,
  heldBy: z.enum(WALLET_HOLDERS).meta({
    description: 'Who holds the wallet, as the customer said.',
  }),
  providerName: z.string().nullable().meta({
    description:
      'The provider the customer named. Null for a self-hosted wallet and for a provider that is not on the list.',
  }),
  recipient: z.enum(RECIPIENTS).meta({
    description: 'Whether the customer or another person receives it.',
  }),
  reviewReason: z.enum(TRAVEL_RULE_REVIEW_REASONS).nullable().meta({
    description: 'Why it waits, or waited, for a person.',
  }),
  reviewLabel: z.string().nullable().meta({
    description: 'That reason in a few words.',
  }),
  reviewAt: z.iso.datetime().nullable().meta({
    description: 'Since when it has waited for a person, or last did.',
  }),
  createdAt: z.iso.datetime(),
  version: versionSchema,
}

const summarySchema = z
  .object({
    ...summaryShape,
    customerName: z.string().nullable().meta({
      description:
        'The name of the customer who sends, for a caller who may decide records. Null for anyone else, for a customer with no name on record, and once the names are deleted.',
    }),
  })
  .meta({
    id: 'TravelRuleSummary',
    description: 'A Travel Rule record, as a list shows it.',
  })

export const travelRuleSchema = z
  .object({
    ...summaryShape,
    reviewMeaning: z.string().nullable(),
    address: z.string().meta({
      description: 'Masked: enough to recognise it, never all of it.',
    }),
    thresholds: z
      .object({
        exchangeFrom: decimalAmountSchema,
        controlFrom: decimalAmountSchema,
      })
      .meta({
        description:
          'The amounts in force when the send was made, in ACUSD: from which details are exchanged with a provider, and from which control of a self-hosted wallet is assessed.',
      }),
    assessment: z
      .object({
        holderName: z.string().nullable().meta({
          description: 'The provider the address belongs to, when known.',
        }),
        controlShown: z.boolean(),
      })
      .nullable()
      .meta({
        description: 'What the vendor said of the address. Null until asked.',
      }),
    method: z.enum(TRAVEL_RULE_METHODS).nullable(),
    methodLabel: z.string().nullable().meta({
      description: 'How it was satisfied, in words.',
    }),
    declineReason: z.enum(TRAVEL_RULE_DECLINE_REASONS).nullable(),
    declineLabel: z.string().nullable(),
    exchange: z
      .object({
        key: z.string().meta({
          description: 'The key the message was sent under.',
        }),
        reference: z.string(),
        answerDueAt: z.iso.datetime().nullable(),
        nextAttemptAt: z.iso.datetime().nullable(),
      })
      .nullable()
      .meta({
        description:
          'The message to the provider. Null while none was taken by the vendor.',
      }),
    names: z
      .discriminatedUnion('status', [
        z.object({
          status: z.literal('shown'),
          originator: z.string().nullable(),
          recipient: z.string().nullable(),
        }),
        z.object({ status: z.literal('not_permitted') }),
        z.object({ status: z.literal('deleted') }),
        z.object({ status: z.literal('left_out') }),
      ])
      .meta({
        description:
          'Who sends and who receives. `shown` only to a caller who may decide records. `deleted` once the retention period is over. `left_out` of the answer to a write, which is kept for a replay: load the record to read them.',
      }),
    namesDeleteAfter: z.iso.datetime().nullable().meta({
      description:
        'When the names are deleted. Null while the send is under way, and once they are gone.',
    }),
    customer: z.object({
      id: z.uuid(),
      kind: z.enum(CUSTOMER_KINDS),
      status: z.enum(CUSTOMER_STATUSES),
      verified: z.boolean(),
    }),
    transferState: z
      .enum(TRANSFER_STATES as [TransferState, ...TransferState[]])
      .meta({ description: "The product's own state of the send." }),
    decision: z
      .object({
        by: z.object({ id: z.string(), name: z.string().nullable() }),
        at: z.iso.datetime(),
        noteLabel: z.string(),
      })
      .nullable()
      .meta({ description: 'Who approved or rejected it, and why.' }),
    approveNotes: z.array(approveNoteSchema).meta({
      description: 'The notes that fit an approval of this record.',
    }),
    timeline: z.array(timelineEntrySchema),
    actions: actionsSchema,
    approval: recordApprovalSchema,
    auditTrail: auditTrailSchema.nullable().meta({
      description:
        'The audit rows about the record: the review, and what a person decided. Null for a role that does not read the audit log.',
    }),
  })
  .meta({
    id: 'TravelRule',
    description: 'A Travel Rule record, with what ops needs to decide it.',
  })

const params = z.object({
  transferId: z.uuid().meta({ description: 'The id of the send.' }),
})

const notFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description:
    'There is no Travel Rule record for this id, or it is about your own customer account.',
}

const decisionProblems: RouteProblem[] = [
  notFound,
  staleRecordProblem,
  ledgerAheadProblem,
  {
    status: 409,
    code: TRAVEL_RULE_ERROR_CODES.not_in_review,
    description: 'The record does not wait for a person.',
  },
  {
    status: 403,
    code: TRAVEL_RULE_ERROR_CODES.own_customer,
    description:
      "The record is about the caller's own customer account. Someone else has to decide it.",
  },
]

const readOf = {
  method: 'GET',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:travel-rule:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
} as const

const decisionOf = {
  method: 'POST',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:travel-rule:decide',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
} as const

export const listTravelRuleContract = defineContract({
  ...readOf,
  operationId: 'listTravelRule',
  path: '/api/ops/v1/travel-rule',
  summary: 'Travel Rule records, a page at a time',
  description:
    'Records in review (`state=in_review`, the default) come by how long they have waited, the longest first. Every other list comes newest first. Pass `nextCursor` back as `cursor` for the next page, with the same state. A record about your own customer account is never listed.',
  request: {
    query: z.object({
      state: z.enum(TRAVEL_RULE_LIST_FILTERS).optional().meta({
        description: 'One state, or `all`. `in_review` when left out.',
      }),
      cursor: z.string().min(1).max(200).optional().meta({
        description: 'The `nextCursor` of the page before.',
      }),
      limit: pageLimit({ max: 100 }).meta({
        description: 'Records per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of records.',
      body: z.object({
        records: z.array(summarySchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
})

export const getTravelRuleContract = defineContract({
  ...readOf,
  operationId: 'getTravelRule',
  path: '/api/ops/v1/travel-rule/{transferId}',
  summary: 'The Travel Rule record of one send',
  description:
    'What the customer said of the address, what the vendor said, the message and its answer, the moves and, for each action, whether the caller may take it now. The names are there only for a caller who may decide records. A record about your own customer account answers 404, as one that does not exist.',
  request: { params },
  responses: {
    200: { description: 'The record.', body: travelRuleSchema },
  },
  problems: [notFound],
})

export const approveTravelRuleContract = defineContract({
  ...decisionOf,
  operationId: 'approveTravelRule',
  path: '/api/ops/v1/travel-rule/{transferId}/approve',
  summary: 'Approve a Travel Rule record',
  description:
    'Says that the duty was met another way, and lets the send go on to the custodian. Send how it was met, as one of the `approveNotes` of the record, and the `version` you looked at as `expectedVersion`. Needs a fresh step-up. From the amount of SECOND_APPROVAL_FROM on it changes nothing, files a request for a second person and answers 202.',
  stepUp: 'ops:travel-rule:approve',
  request: {
    params,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      note: approveNoteSchema,
      onlyAsk: onlyAskSchema,
    }),
  },
  responses: {
    200: { description: 'The record, approved.', body: travelRuleSchema },
    202: {
      description: 'Filed for a second person. The record is still in review.',
      body: travelRuleSchema,
    },
  },
  problems: [...decisionProblems, approvalPendingProblem],
})

export const rejectTravelRuleContract = defineContract({
  ...decisionOf,
  operationId: 'rejectTravelRule',
  path: '/api/ops/v1/travel-rule/{transferId}/reject',
  summary: 'Reject a send at its Travel Rule record',
  description:
    'Ends the send, and gives the customer the money back. The customer is told only that it could not be completed. Send why, as a note from the fixed list, and the `version` you looked at as `expectedVersion`.',
  stepUp: null,
  request: {
    params,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      note: rejectNoteSchema,
    }),
  },
  responses: {
    200: { description: 'The record, rejected.', body: travelRuleSchema },
  },
  problems: decisionProblems,
})

export const askTravelRuleAgainContract = defineContract({
  ...decisionOf,
  operationId: 'askTravelRuleAgain',
  path: '/api/ops/v1/travel-rule/{transferId}/ask-again',
  summary: 'Try a Travel Rule record again',
  description:
    'Sends the record back to background work. When the provider has the message already it is asked about that one, and no second message goes out. Otherwise the address is looked up again, and the rules decide anew.',
  stepUp: null,
  request: {
    params,
    body: z.object({ expectedVersion: expectedVersionSchema }),
  },
  responses: {
    200: {
      description: 'The record, under way again.',
      body: travelRuleSchema,
    },
  },
  problems: [
    ...decisionProblems,
    {
      status: 409,
      code: TRAVEL_RULE_ERROR_CODES.nothing_to_ask,
      description: 'Another try would give the same answer.',
    },
  ],
})
