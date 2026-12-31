import 'server-only'

import { z } from 'zod'

import {
  APPROVAL_DECISIONS,
  APPROVAL_GATE_REASONS,
} from '~domain/approvals/gate'
import {
  APPROVAL_ACTIONS,
  APPROVAL_ERROR_CODES,
  APPROVAL_LAPSE_REASONS,
  APPROVAL_STATES,
  APPROVAL_SUBJECTS,
} from '~domain/approvals/request'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import { holdFindingShape } from './holds'
import {
  actionGateSchemas,
  auditTrailSchema,
  decimalAmountSchema,
  expectedVersionSchema,
  ledgerAheadProblem,
  pageLimit,
  staleRecordProblem,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// The requests for a second person's approval. Whoever asked, someone
// else approves, and approving does what was asked in the same step. A
// request about the caller's own money is not in any answer.

const time = z.iso.datetime()
const person = z.object({ id: z.string(), name: z.string().nullable() })

const stateSchema = z.enum(APPROVAL_STATES).meta({
  id: 'ApprovalState',
  description:
    '`pending` waits for a second person. `approved`: it was confirmed, and done. `declined` by someone else, `withdrawn` by the person who asked. `lapsed`: it ran out of time, or the record changed first.',
})

/** What the list can be narrowed to. */
export const APPROVAL_LIST_FILTERS = ['pending', 'closed'] as const
export type ApprovalListFilter = (typeof APPROVAL_LIST_FILTERS)[number]

const { actions: actionsSchema } = actionGateSchemas({
  name: 'Approval',
  record: 'the request',
  actions: APPROVAL_DECISIONS,
  reasons: APPROVAL_GATE_REASONS,
})

const summaryShape = {
  id: z.uuid(),
  state: stateSchema,
  action: z.enum(APPROVAL_ACTIONS).meta({
    description: 'What approving does, as a code.',
  }),
  title: z.string().meta({ description: 'The action in a few words.' }),
  asset: z.string().nullable(),
  amount: decimalAmountSchema.nullable().meta({
    description:
      'Null for a change of roles or of a level, and for a frozen account.',
  }),
  customerId: z.uuid().nullable().meta({
    description:
      'Whose money or account it is about. Null for a change of roles.',
  }),
  aboutName: z.string().nullable().meta({
    description:
      'Who it is about: what the customer is called, or the user whose roles change. Null when there is no name.',
  }),
  requestedBy: person,
  requestedAt: time,
  expiresAt: time,
  closedAt: time.nullable(),
  version: versionSchema,
}

export const approvalSummarySchema = z.object(summaryShape).meta({
  id: 'ApprovalSummary',
  description: 'A request for a second person, as the list shows it.',
})

export const approvalSchema = z
  .object({
    ...summaryShape,
    effect: z.string().meta({
      description: 'What approving does to the record and the money, in words.',
    }),
    noteLabel: z.string().nullable().meta({
      description: 'Why it was asked for, when the action takes a note.',
    }),
    warning: z.string().nullable().meta({
      description:
        'What to rule out first, such as that the provider may have the payout already.',
    }),
    because: z.string().nullable().meta({
      description:
        'Why it takes two people although its amount alone takes one: what the person who asked had let through for this customer in the 24 hours before is added to it. Null otherwise.',
    }),
    subject: z
      .object({
        type: z.enum(Object.values(APPROVAL_SUBJECTS)),
        id: z.string(),
      })
      .meta({ description: 'The record it is about.' }),
    hold: z.object(holdFindingShape).nullable().meta({
      description:
        'Why the payment was held, for a request to release one: what the page of the hold says of it. Null for any other request, and for a role that does not read holds.',
    }),
    about: z
      .object({
        userId: z.string(),
        name: z.string().nullable(),
        email: z.string().nullable(),
      })
      .meta({ description: 'The customer, or the user whose roles change.' }),
    closedBy: person.nullable().meta({
      description: 'Who approved, declined or withdrew it.',
    }),
    lapseReason: z.enum(APPROVAL_LAPSE_REASONS).nullable(),
    someoneCanApprove: z.boolean().meta({
      description:
        'For a request that waits: whether anyone but the person who asked holds a role that approves it.',
    }),
    timeline: z.array(timelineEntrySchema),
    actions: actionsSchema,
    auditTrail: auditTrailSchema.nullable().meta({
      description:
        'The audit rows of the request. Null for a role that does not read the audit log.',
    }),
  })
  .meta({
    id: 'Approval',
    description: 'A request, with what a second person needs to decide.',
  })

const params = z.object({
  approvalId: z.uuid().meta({ description: 'The id of the request.' }),
})

const notFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description:
    'There is no request with this id, or it is about your own customer account.',
}

const readOf = {
  method: 'GET',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:approvals:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
} as const

const decisionOf = {
  method: 'POST',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:approvals:decide',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
} as const

const body = z.object({ expectedVersion: expectedVersionSchema })

const closed: RouteProblem = {
  status: 409,
  code: APPROVAL_ERROR_CODES.closed,
  description: 'The request has ended already.',
}

export const listApprovalsContract = defineContract({
  ...readOf,
  operationId: 'listApprovals',
  path: '/api/ops/v1/approvals',
  summary: 'Requests for a second person, a page at a time',
  description:
    'Requests that wait (`state=pending`, the default) come oldest first, and the ones that ended newest first. Pass `nextCursor` back as `cursor` for the next page, with the same state. A request about your own customer account is never listed.',
  request: {
    query: z.object({
      state: z.enum(APPROVAL_LIST_FILTERS).optional().meta({
        description: '`pending` when left out.',
      }),
      cursor: z.string().min(1).max(200).optional().meta({
        description: 'The `nextCursor` of the page before.',
      }),
      limit: pageLimit({ max: 100 }).meta({
        description: 'Requests per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of requests.',
      body: z.object({
        approvals: z.array(approvalSummarySchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
})

export const getApprovalContract = defineContract({
  ...readOf,
  operationId: 'getApproval',
  path: '/api/ops/v1/approvals/{approvalId}',
  summary: 'One request for a second person',
  description:
    'Who asked for what and why, the amount, what approving does, and whether the caller may approve or decline it now.',
  request: { params },
  responses: { 200: { description: 'The request.', body: approvalSchema } },
  problems: [notFound],
})

export const approveApprovalContract = defineContract({
  ...decisionOf,
  operationId: 'approveApproval',
  path: '/api/ops/v1/approvals/{approvalId}/approve',
  summary: 'Approve what another person asked for',
  description:
    'Does what was asked, in the same step. Every check of the action runs again for the person who asked, with the roles they hold now, and any problem of that action can be the answer. Send the `version` you looked at as `expectedVersion`. Needs a fresh step-up for each one. Nobody approves their own request, or one about their own account.',
  stepUp: 'ops:approval:decide',
  request: { params, body },
  responses: {
    200: {
      description: 'The request, approved, and its action done.',
      body: approvalSchema,
    },
  },
  problems: [
    notFound,
    staleRecordProblem,
    ledgerAheadProblem,
    closed,
    {
      status: 409,
      code: APPROVAL_ERROR_CODES.expired,
      description: 'The request ran out of time.',
    },
    {
      status: 409,
      code: APPROVAL_ERROR_CODES.subject_changed,
      description: 'The record changed after the request was made.',
    },
    {
      status: 409,
      code: APPROVAL_ERROR_CODES.requester_not_permitted,
      description: 'The person who asked no longer has the role for it.',
    },
    {
      status: 403,
      code: APPROVAL_ERROR_CODES.own_request,
      description: 'The caller asked for it.',
    },
    {
      status: 403,
      code: APPROVAL_ERROR_CODES.own_account,
      description: "It is about the caller's own roles.",
    },
  ],
})

export const declineApprovalContract = defineContract({
  ...decisionOf,
  operationId: 'declineApproval',
  path: '/api/ops/v1/approvals/{approvalId}/decline',
  summary: 'Decline or withdraw a request',
  description:
    'Ends the request and changes nothing else. For the person who asked it is a withdrawal, for anyone else a decline.',
  stepUp: null,
  request: { params, body },
  responses: {
    200: { description: 'The request, ended.', body: approvalSchema },
  },
  problems: [notFound, staleRecordProblem, closed],
})
