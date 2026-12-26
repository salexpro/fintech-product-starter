import 'server-only'

import { z } from 'zod'

import { HOLD_STATES } from '~domain/compliance/holds'
import { COUNTERPARTY_KINDS } from '~domain/compliance/screening'
import { CUSTOMER_STATUSES } from '~domain/customers/customer'
import { OUTBOX_STATUSES } from '~domain/outbox/events'
import {
  EXIT_EFFECTS,
  TRANSFER_EXITS,
  TRANSFER_GATE_REASONS,
  TRANSFER_OPS_ERROR_CODES,
  TRANSFER_RESOLVE_ERROR_CODES,
  TRANSFER_RESOLVE_NOTES,
} from '~domain/transfers/ops-gate'
import { TRANSFER_STATES, type TransferState } from '~domain/transfers/states'
import {
  TRANSFER_ERROR_CODES,
  TRANSFER_KINDS,
  TRANSFER_RAILS,
} from '~domain/transfers/transfer'
import { TRAVEL_RULE_STATES } from '~domain/travel-rule/record'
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
  ledgerAheadProblem,
  ledgerPostingSchema,
  pageLimit,
  recordApprovalSchema,
  staleRecordProblem,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// The transfers of the ops console: every deposit and withdrawal, the
// parked ones first, and the ways out of `parked`. Everything here is
// for staff. A customer never sees the product's own states, why a
// transfer was parked, who resolved it or what a provider said.

const STATES = TRANSFER_STATES as [TransferState, ...TransferState[]]

export const opsTransferStateSchema = z.enum(STATES).meta({
  id: 'OpsTransferState',
  description:
    "The product's own state of a transfer, as staff read it. `parked` waits for a person. A customer is shown a shorter list.",
})

export const transferExitSchema = z.enum(TRANSFER_EXITS).meta({
  id: 'TransferExit',
  description:
    'A state a parked transfer can be sent to: back to the one it was parked from, or on to an end. Which ones a transfer allows depends on its kind and that state.',
})

export const transferExitEffectSchema = z.enum(EXIT_EFFECTS).meta({
  id: 'TransferExitEffect',
  description:
    '`resume` carries on from the step it stopped at. `settle` posts the settlement. `fail` undoes what was posted and gives locked money back. `return` undoes what was posted, as a return.',
})

export const transferResolveNoteSchema = z.enum(TRANSFER_RESOLVE_NOTES).meta({
  id: 'TransferResolveNote',
  description: 'Why a person resolved a parked transfer, from a fixed list.',
})

const { actions: transferActionsSchema } = actionGateSchemas({
  name: 'Transfer',
  record: 'the transfer',
  actions: TRANSFER_EXITS,
  reasons: TRANSFER_GATE_REASONS,
})

const opsTransferSummaryShape = {
  id: z.uuid(),
  kind: z.enum(TRANSFER_KINDS),
  rail: z.enum(TRANSFER_RAILS),
  state: opsTransferStateSchema,
  parkedFrom: opsTransferStateSchema.nullable().meta({
    description:
      'The state a parked transfer was parked from. Null while it is not parked.',
  }),
  reason: z.string().nullable().meta({
    description:
      'Why it left the normal path, as a code such as PROVIDER_RETRIES_EXHAUSTED. Null on the normal path.',
  }),
  reasonLabel: z.string().nullable().meta({
    description: 'The reason in a few words, when there are words for it.',
  }),
  customerId: z.uuid(),
  customerName: customerNameSchema,
  asset: z.string().meta({ description: 'USD or ACUSD.' }),
  amount: decimalAmountSchema,
  providerReference: z.string().nullable().meta({
    description:
      "The provider's own id for the transfer, once it has taken it.",
  }),
  createdAt: z.iso.datetime(),
  parkedAt: z.iso.datetime().nullable().meta({
    description:
      'When a parked transfer was last parked: how long it has waited. Null otherwise.',
  }),
  version: versionSchema,
}

export const opsTransferSummarySchema = z.object(opsTransferSummaryShape).meta({
  id: 'OpsTransferSummary',
  description: 'A transfer, as the list of the ops console shows it.',
})

const transferOutboxEventSchema = z
  .object({
    id: z.string().meta({ description: 'The order it was appended in.' }),
    eventId: z.uuid().meta({
      description: 'The id the outbox knows it by: `getOutboxEvent` takes it.',
    }),
    type: z.string().meta({ description: 'Such as transfer.status_due.' }),
    status: z.enum(OUTBOX_STATUSES),
    attempts: z.int().min(0),
    lastError: z.string().nullable().meta({
      description:
        'What went wrong on the last failed attempt, in words. Never a stack trace.',
    }),
    createdAt: z.iso.datetime(),
    nextAttemptAt: z.iso.datetime(),
    processedAt: z.iso.datetime().nullable(),
  })
  .meta({
    id: 'TransferOutboxEvent',
    description: 'One event of the transfer in the outbox.',
  })

export const opsTransferSchema = z
  .object({
    ...opsTransferSummaryShape,
    providerKey: z.string().meta({
      description:
        'The idempotency key the platform hands the transfer to its provider under, such as `payout:<id>`. Ask the provider by it.',
    }),
    attempt: z.int().min(0).meta({
      description:
        'How often the provider was asked where it stands, since it was created or last resumed.',
    }),
    resumes: z.int().min(0).meta({
      description: 'How often a person sent it back from `parked`.',
    }),
    nextAttemptAt: z.iso.datetime().nullable().meta({
      description: 'When the provider is asked next. Null while nothing waits.',
    }),
    waitsUntil: z.iso.datetime().nullable().meta({
      description:
        'Until when a withdrawal is not handed over, because the customer got back into their account a short while ago. Nobody can end that early. Null for every other transfer.',
    }),
    completedAt: z.iso.datetime().nullable(),
    settledAt: z.iso.datetime().nullable(),
    counterparty: z
      .object({
        kind: z.enum(COUNTERPARTY_KINDS),
        label: z.string(),
        reference: z.string().meta({
          description: 'Masked: enough to recognise it, never all of it.',
        }),
      })
      .nullable()
      .meta({
        description:
          'The bank account it comes from or goes to, or the address it goes to.',
      }),
    customer: z.object({
      id: z.uuid(),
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
    park: z
      .object({
        from: opsTransferStateSchema,
        reason: z.string().nullable(),
        label: z.string(),
        meaning: z.string(),
        at: z.iso.datetime().nullable(),
        providerMayHave: z.boolean().nullable().meta({
          description:
            'True when the provider may have taken a payout before it was parked. Ask the provider under `providerKey` before ending it.',
        }),
        attempts: z.int().nullable().meta({
          description: 'The tries of the hand-over, when that was the cause.',
        }),
        checks: z.int().nullable().meta({
          description: 'The status checks made, when that was the cause.',
        }),
        because: z.string().nullable().meta({
          description: 'Why the customer could not be paid, in words.',
        }),
        returnReason: z.string().nullable().meta({
          description: 'The reason the bank gave for a late return.',
        }),
      })
      .nullable()
      .meta({
        description:
          'Why and when a parked transfer was parked. Null while it is not parked.',
      }),
    holdId: z.string().nullable().meta({
      description: 'The screening hold that stopped a withdrawal, if any.',
    }),
    hold: z
      .object({
        id: z.uuid(),
        state: z.enum(HOLD_STATES),
        reason: z.string(),
        reasonLabel: z.string(),
        openedAt: z.iso.datetime(),
      })
      .nullable()
      .meta({ description: 'That hold, when it can be read.' }),
    travelRule: z
      .object({ state: z.enum(TRAVEL_RULE_STATES), stateLabel: z.string() })
      .nullable()
      .meta({
        description:
          'Where the Travel Rule record of a send to an address stands. Null for any other transfer, for one from before the records, and for a role that does not read them.',
      }),
    payout: z
      .object({
        payable: z.boolean(),
        because: z.string().nullable().meta({
          description: 'Why not, in words. Null when the customer is payable.',
        }),
        frozenSince: z.boolean().meta({
          description:
            'Whether the account was frozen after the customer asked for this payout, or after a person last sent it on. It then stops at its hand-over, also once the account goes on, and only a person who sends it back lets it go out.',
        }),
      })
      .nullable()
      .meta({
        description:
          'For a parked withdrawal that can go back to `submitting`: whether the customer can be paid right now, by the check the payout makes. If not, the payout parks again and nothing is sent. Null otherwise.',
      }),
    timeline: z.array(timelineEntrySchema).meta({
      description:
        "The moves of the transfer, oldest first, in the product's own states and in words for ops.",
    }),
    postings: z.array(ledgerPostingSchema).nullable().meta({
      description:
        'The journals of the transfer. Null for a role that does not read the ledger.',
    }),
    auditTrail: auditTrailSchema.nullable().meta({
      description:
        'The audit rows about the transfer. Null for a role that does not read the audit log.',
    }),
    events: z.array(transferOutboxEventSchema).nullable().meta({
      description:
        'The outbox events of the transfer, in the order they were appended. Null for a role that does not read the outbox.',
    }),
    exits: z
      .array(
        z.object({
          to: transferExitSchema,
          effect: transferExitEffectSchema,
          secondPerson: z.boolean().meta({
            description:
              'Whether it needs a second person now. Carrying on does only where it decides about money the system stopped, by the reason of the park or by a freeze since.',
          }),
        })
      )
      .meta({
        description:
          'The ways out of `parked` the machine allows for this transfer, in order. Empty while it is not parked.',
      }),
    actions: transferActionsSchema,
    approval: recordApprovalSchema,
  })
  .meta({
    id: 'OpsTransfer',
    description:
      'A transfer, with what ops needs to understand it and to resolve it when it is parked.',
  })

const transferIdParams = z.object({
  transferId: z.uuid().meta({ description: 'The id of the transfer.' }),
})

const notFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description:
    'There is no transfer with this id, or it is about your own customer account.',
}

/** What the list can be searched by: an exact id or provider reference. */
const SEARCH = /^[A-Za-z0-9_:.-]+$/

export const listOpsTransfersContract = defineContract({
  operationId: 'listOpsTransfers',
  method: 'GET',
  path: '/api/ops/v1/transfers',
  summary: 'Deposits and withdrawals, a page at a time',
  description:
    'Parked transfers (`state=parked`) come by when each was last parked, so the one that has waited longest is on top. Every other list comes newest first. Pass `nextCursor` back as `cursor` for the next page, with the same filters. A transfer about your own customer account is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:transfers:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {
    query: z.object({
      state: opsTransferStateSchema.optional().meta({
        description: 'One state, such as `parked`. Every state when left out.',
      }),
      view: z.enum(['stuck']).optional().meta({
        description:
          '`stuck`: only those that do not go on without a person, as the home of the console counts them. Parked, behind a dead outbox event, or with an answer of the provider that cannot be read.',
      }),
      kind: z.enum(TRANSFER_KINDS).optional().meta({
        description: '`deposit` or `withdrawal`. Both when left out.',
      }),
      customerId: z.uuid().optional().meta({
        description: 'The transfers of one customer.',
      }),
      search: z.string().trim().min(1).max(100).regex(SEARCH).optional().meta({
        description:
          "An exact transfer id, or the provider's reference for a transfer.",
      }),
      cursor: z.string().min(1).max(200).optional().meta({
        description: 'The `nextCursor` of the page before.',
      }),
      limit: pageLimit({ max: 100 }).meta({
        description: 'Transfers per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of transfers.',
      body: z.object({
        transfers: z.array(opsTransferSummarySchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
})

export const getOpsTransferContract = defineContract({
  operationId: 'getOpsTransfer',
  method: 'GET',
  path: '/api/ops/v1/transfers/{transferId}',
  summary: 'One transfer, for ops',
  description:
    'The facts, the customer, why it was parked, the moves, the journals, the audit rows, the outbox events and, for each way out of `parked`, whether the caller may take it now. A transfer of your own customer account answers 404, as one that does not exist.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:transfers:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params: transferIdParams },
  responses: {
    200: { description: 'The transfer.', body: opsTransferSchema },
  },
  problems: [notFound],
})

export const resolveTransferContract = defineContract({
  operationId: 'resolveTransfer',
  method: 'POST',
  path: '/api/ops/v1/transfers/{transferId}/resolve',
  summary: 'Resolve a parked transfer',
  description:
    'Sends a parked transfer back to the state it was parked from, to carry on, or on to an end: `settled` posts the settlement, `failed` and `returned` undo what was posted. Send one of its `exits` as `to`, why as a note from the fixed list, and the `version` you looked at as `expectedVersion`. Needs a fresh step-up for each one, and is refused for a transfer of your own customer account. From the amount of SECOND_APPROVAL_FROM on, an end, and carrying on where the `exits` say `secondPerson`, changes nothing, files a request for a second person and answers 202.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:transfers:resolve',
  stepUp: 'ops:transfer:resolve',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: transferIdParams,
    body: z.object({
      to: transferExitSchema,
      note: transferResolveNoteSchema,
      expectedVersion: expectedVersionSchema,
      onlyAsk: onlyAskSchema,
    }),
  },
  responses: {
    200: { description: 'The transfer, resolved.', body: opsTransferSchema },
    202: {
      description: 'Filed for a second person. The transfer is still parked.',
      body: opsTransferSchema,
    },
  },
  problems: [
    notFound,
    staleRecordProblem,
    ledgerAheadProblem,
    approvalPendingProblem,
    {
      status: 409,
      code: TRANSFER_OPS_ERROR_CODES.not_parked,
      description:
        'The transfer is not parked. Background work moves it, or it has ended.',
    },
    {
      status: 409,
      code: TRANSFER_OPS_ERROR_CODES.exit_not_allowed,
      description:
        'The transfer cannot go to that state from the one it was parked at. Its `exits` list the ones it can.',
    },
    {
      status: 409,
      code: TRANSFER_OPS_ERROR_CODES.not_handed_over,
      description:
        'The payout never reached the provider, so it cannot be marked settled. Carry on, or mark it failed.',
    },
    {
      status: 409,
      code: TRANSFER_RESOLVE_ERROR_CODES.provider_not_confirmed,
      description:
        'The provider may have taken the payout. Failing it takes the note CONFIRMED_WITH_PROVIDER, once the provider says it did not.',
    },
    {
      status: 403,
      code: TRANSFER_OPS_ERROR_CODES.own_customer,
      description:
        "The transfer is about the caller's own customer account. Someone else has to resolve it.",
    },
    {
      status: 409,
      code: TRANSFER_ERROR_CODES.insufficient_funds,
      description:
        'Undoing the transfer would take back money the customer no longer has, as with a late return of a deposit they spent. Nothing was changed.',
    },
  ],
})
