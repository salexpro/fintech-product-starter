import 'server-only'

import { z } from 'zod'

import {
  BREAK_STATES,
  BREAK_TYPES,
  RESOLVE_REASONS,
} from '~domain/reconciliation/break'
import {
  BREAK_GATE_REASONS,
  RECON_ERROR_CODES,
} from '~domain/reconciliation/gate'
import { MATCH_RULES } from '~domain/reconciliation/matching'
import { DAY_STATUSES } from '~domain/reconciliation/proof'
import {
  BANK_LINE_KINDS,
  IMPORT_PROBLEMS,
} from '~domain/reconciliation/statement'
import { TRANSFER_STATES, type TransferState } from '~domain/transfers/states'
import { TRANSFER_KINDS } from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import {
  actionGateSchemas,
  auditTrailSchema,
  decimalAmountSchema,
  expectedVersionSchema,
  pageLimit,
  staleRecordProblem,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// Reconciliation with the bank, for the ops console: the days with the
// proof of each, and the breaks. Nothing here moves money. What is
// about the caller's own customer account is left out of every list and
// count. The sums of a day are whole for everyone.

const time = z.iso.datetime()

/** Above zero into the bank account, below zero out of it. */
const signed = () => z.string().regex(/^-?(0|[1-9]\d*)(\.\d+)?$/)

export const bankLineKindSchema = z.enum(BANK_LINE_KINDS).meta({
  id: 'BankLineKind',
  description: 'What the bank says a line is.',
})

export const reconBreakTypeSchema = z.enum(BREAK_TYPES).meta({
  id: 'ReconBreakType',
  description:
    '`duplicate_at_bank`: the reference and kind already have a line. `amount_differs`: both sides have it, for different amounts. `unknown_at_bank`: no single record fits the line. `not_in_ledger`: the line is about a record the ledger has not booked. `not_at_bank`: the ledger booked it and the bank has not.',
})

export const reconBreakStateSchema = z.enum(BREAK_STATES).meta({
  id: 'ReconBreakState',
  description:
    '`open` waits for a person or for the missing side. `cleared`: the missing side came and matched. `resolved`: a person ended it with a reason.',
})

export const reconResolveReasonSchema = z.enum(RESOLVE_REASONS).meta({
  id: 'ReconResolveReason',
  description:
    'Why a person ends a break. `OFFSET_AT_BANK` pairs the line with one that cancels it. The other two leave the amount in the difference, as accepted. None posts a journal.',
})

const bankLineShape = {
  id: z.uuid(),
  statementId: z.uuid(),
  kind: bankLineKindSchema,
  amount: signed(),
  bookedAt: time.meta({
    description: 'When the bank booked it. This decides its day.',
  }),
  valueDate: z.iso.date().nullable().meta({
    description: 'The day the bank counts it from. Only shown.',
  }),
  providerReference: z.string().nullable(),
  ourReference: z.string().nullable(),
  description: z.string().nullable().meta({
    description: "The bank's words, shortened, with long numbers masked.",
  }),
}

export const bankLineSchema = z.object(bankLineShape).meta({
  id: 'BankLine',
  description: 'One line of a bank statement.',
})

const placedLineSchema = z
  .object({
    ...bankLineShape,
    statementDay: time.meta({
      description: 'The start of the period of its statement.',
    }),
  })
  .meta({ id: 'PlacedBankLine' })

const proofSchema = z
  .object({
    bank: signed().meta({
      description: "The bank's closing balance.",
    }),
    ledger: signed().meta({
      description: 'The cash the ledger dates before the cut-off.',
    }),
    difference: signed().meta({ description: '`bank - ledger`.' }),
    inFlight: signed().meta({
      description:
        'Of the difference: movements one side had booked by the cut-off and the other had not, with nothing wrong so far.',
    }),
    openBreaks: signed().meta({
      description:
        'Of the difference: breaks that are open now, of this day and of the days before.',
    }),
    accepted: signed().meta({
      description: 'Of the difference: what a person accepted.',
    }),
    unexplained: signed().meta({
      description: 'What is left. Zero when every cent is accounted for.',
    }),
    atOpening: signed().meta({
      description:
        'Of `unexplained`: how far the opening balance of the first statement was from the ledger at that moment. The same on every day.',
    }),
  })
  .meta({
    id: 'ReconProof',
    description:
      'Why the bank and the ledger differ at the cut-off: `difference = inFlight + openBreaks + accepted + unexplained`, as things are known now.',
  })

const statementShape = {
  id: z.uuid(),
  sequence: z.int(),
  periodStart: time,
  periodEnd: time.meta({
    description: 'The cut-off. The period does not include it.',
  }),
  status: z.enum(DAY_STATUSES).meta({
    description:
      '`unexplained`: something adds up to nothing known. `open`: a break of this day is open. `waiting`: something of this day has no other side yet, and may still get it. `carried`: nothing of this day is open or waits, and something of a day before is or does. `accepted`: everything has its match but what a person accepted. `clean`: everything booked up to the end of the day has its match. The status counts what is about your own account, as the sums do.',
  }),
  openBreaks: z.int().min(0).meta({
    description:
      'The open breaks of this day, without those about your own account.',
  }),
  proof: proofSchema,
}

export const reconStatementSummarySchema = z
  .object(statementShape)
  .meta({ id: 'ReconStatementSummary' })

export const reconImportSchema = z
  .object({
    problem: z.enum(IMPORT_PROBLEMS).nullable().meta({
      description:
        '`refused`: the last statement did not pass its checks, and the later ones wait. `no_statement`: none has come for 36 hours. Null when neither.',
    }),
    message: z.string().nullable().meta({
      description: 'Why a statement was refused, in a sentence.',
    }),
    coveredTo: time.nullable().meta({
      description: 'Up to when statements have come. Null before the first.',
    }),
    nextRunAt: time.nullable().meta({
      description: 'From when the next run checks again.',
    }),
    notCovered: z.int().min(0).meta({
      description:
        'Movements in the ledger that no statement covers yet, without your own.',
    }),
  })
  .meta({ id: 'ReconImport', description: 'Where the import stands.' })

export const reconBreakSummarySchema = z
  .object({
    id: z.uuid(),
    type: reconBreakTypeSchema,
    typeLabel: z.string(),
    state: reconBreakStateSchema,
    bankAmount: signed().nullable().meta({
      description: 'What the bank booked. Null when it has no line.',
    }),
    ledgerAmount: signed().nullable().meta({
      description:
        'What the ledger booked. Null when it has nothing, or when its side is in another break of the same movement.',
    }),
    difference: signed().meta({
      description: 'What it adds to bank minus ledger.',
    }),
    bookedAt: time,
    openedAt: time,
    endedAt: time.nullable(),
    reason: reconResolveReasonSchema.nullable(),
    reasonLabel: z.string().nullable(),
    version: versionSchema,
  })
  .meta({ id: 'ReconBreakSummary' })

export const reconWaitingItemSchema = z
  .object({
    side: z.enum(['bank', 'ledger']).meta({
      description: 'The side that has it.',
    }),
    kind: z.string().meta({
      description: 'The kind of line, or of journal.',
    }),
    amount: signed(),
    at: time,
    breakFrom: time.meta({
      description:
        'From when it counts as a break. For a movement of the ledger, statements have to cover that time first.',
    }),
    transferId: z.uuid().nullable(),
    orderId: z.uuid().nullable(),
  })
  .meta({
    id: 'ReconWaitingItem',
    description: 'One side whose other side may still come.',
  })

export const reconStatementSchema = z
  .object({
    ...statementShape,
    openingBalance: signed(),
    importedAt: time,
    breaks: z.array(reconBreakSummarySchema).meta({
      description: 'Every break of the day, ended ones included.',
    }),
    waiting: z.array(reconWaitingItemSchema),
    lines: z
      .array(
        z.object({
          ...bankLineShape,
          matchedBy: z.enum(MATCH_RULES).nullable().meta({
            description:
              'How it was matched. Null for a line that waits or is in a break.',
          }),
          journalId: z.uuid().nullable(),
          breakId: z.uuid().nullable(),
        })
      )
      .meta({ description: 'Up to 200, the ones without a match first.' }),
    moreLines: z.boolean().meta({
      description: 'True when the day has more lines than were sent.',
    }),
  })
  .meta({ id: 'ReconStatement' })

const { actions: breakActionsSchema } = actionGateSchemas({
  name: 'ReconBreak',
  record: 'the break',
  actions: RESOLVE_REASONS,
  reasons: BREAK_GATE_REASONS,
})

export const reconBreakSchema = reconBreakSummarySchema
  .extend({
    meaning: z.string().meta({ description: 'What the break is, in words.' }),
    nextStep: z.string().nullable().meta({
      description: 'What to do about it now, in words. Null once it has ended.',
    }),
    line: placedLineSchema.nullable(),
    otherLine: placedLineSchema.nullable().meta({
      description:
        'The line that cancels it out, or the one a journal was waiting for.',
    }),
    journal: z
      .object({
        id: z.uuid(),
        kind: z.string(),
        amount: signed(),
        at: time.meta({
          description: 'The date of the record it is about.',
        }),
      })
      .nullable(),
    transfer: z
      .object({
        id: z.uuid(),
        kind: z.enum(TRANSFER_KINDS),
        state: z.enum(TRANSFER_STATES as [TransferState, ...TransferState[]]),
        amount: decimalAmountSchema,
      })
      .nullable(),
    order: z
      .object({
        id: z.uuid(),
        symbol: z.string(),
        side: z.enum(['buy', 'sell']),
      })
      .nullable(),
    matchedSince: z.boolean().meta({
      description:
        'True when a person accepted it and its other side came afterwards. It then no longer counts in the difference.',
    }),
    offsets: z.array(bankLineSchema).meta({
      description: 'The lines OFFSET_AT_BANK can name, up to 20.',
    }),
    reasons: z.array(reconResolveReasonSchema).meta({
      description:
        'The reasons that fit this break. None for `not_in_ledger` while its transfer or order can still book it, or once the ledger has.',
    }),
    actions: breakActionsSchema,
    timeline: z.array(timelineEntrySchema),
    auditTrail: auditTrailSchema.nullable().meta({
      description:
        'The audit rows about the break. Null for a role that does not read the audit log.',
    }),
  })
  .meta({ id: 'ReconBreak' })

const shared = {
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:recon:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
} as const

const notFound = (what: string): RouteProblem => ({
  status: 404,
  code: API_ERROR_CODES.not_found,
  description: `There is no ${what} with this id, or it is about your own customer account.`,
})

const page = {
  cursor: z.string().min(1).max(200).optional().meta({
    description: 'The `nextCursor` of the page before.',
  }),
}
const nextCursor = z
  .string()
  .nullable()
  .meta({ description: 'Null on the last page.' })

export const listReconStatementsContract = defineContract({
  ...shared,
  operationId: 'listReconStatements',
  method: 'GET',
  path: '/api/ops/v1/reconciliation/statements',
  summary: 'Bank statements and the proof of each, newest first',
  description:
    "Each statement is a day of the platform's bank account, with why its closing balance and the ledger differ, as things are known now. Also says where the import stands.",
  request: {
    query: z.object({
      ...page,
      limit: pageLimit({ max: 31 }).meta({
        description: 'Statements per page, 14 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of statements.',
      body: z.object({
        import: reconImportSchema,
        statements: z.array(reconStatementSummarySchema),
        nextCursor,
      }),
    },
  },
})

export const getReconStatementContract = defineContract({
  ...shared,
  operationId: 'getReconStatement',
  method: 'GET',
  path: '/api/ops/v1/reconciliation/statements/{statementId}',
  summary: 'One statement: its proof, breaks and lines',
  request: { params: z.object({ statementId: z.uuid() }) },
  responses: {
    200: { description: 'The statement.', body: reconStatementSchema },
  },
  problems: [
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'There is no statement with this id.',
    },
  ],
})

export const listReconBreaksContract = defineContract({
  ...shared,
  operationId: 'listReconBreaks',
  method: 'GET',
  path: '/api/ops/v1/reconciliation/breaks',
  summary: 'Reconciliation breaks, a page at a time',
  description:
    'Open breaks come by how long they have waited, the longest first. Ended ones come newest first. A break about your own customer account is never listed.',
  request: {
    query: z.object({
      state: reconBreakStateSchema.default('open'),
      type: reconBreakTypeSchema.optional(),
      ...page,
      limit: pageLimit({ max: 100 }).meta({
        description: 'Breaks per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of breaks.',
      body: z.object({
        breaks: z.array(reconBreakSummarySchema),
        nextCursor,
        open: z
          .object({
            breaks: z.int().min(0),
            amount: decimalAmountSchema.meta({
              description:
                'Each by its size, so that one above zero and one below do not cancel out. The figure of `getOpsMoney`.',
            }),
            net: signed().meta({
              description: 'With their signs, as the sums of a day have them.',
            }),
          })
          .meta({
            description:
              'What all the open breaks come to, whatever the filter and the page.',
          }),
      }),
    },
  },
})

const breakParams = z.object({ breakId: z.uuid() })

export const getReconBreakContract = defineContract({
  ...shared,
  operationId: 'getReconBreak',
  method: 'GET',
  path: '/api/ops/v1/reconciliation/breaks/{breakId}',
  summary: 'One break, with both sides and what to do next',
  request: { params: breakParams },
  responses: { 200: { description: 'The break.', body: reconBreakSchema } },
  problems: [notFound('break')],
})

export const resolveReconBreakContract = defineContract({
  ...shared,
  operationId: 'resolveReconBreak',
  method: 'POST',
  path: '/api/ops/v1/reconciliation/breaks/{breakId}/resolve',
  summary: 'End a reconciliation break',
  description:
    "Ends an open break with one of its `reasons`. `OFFSET_AT_BANK` also takes `offsetLineId`, one of the break's `offsets`, and matches the two lines with each other. No reason posts a journal. Needs a fresh step-up, and is refused for a break about your own customer account.",
  permission: 'ops:recon:resolve',
  stepUp: 'ops:recon:resolve',
  idempotent: true,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: breakParams,
    body: z.object({
      reason: reconResolveReasonSchema,
      offsetLineId: z.uuid().optional(),
      expectedVersion: expectedVersionSchema,
    }),
  },
  responses: {
    200: { description: 'The break, ended.', body: reconBreakSchema },
  },
  problems: [
    notFound('break'),
    staleRecordProblem,
    {
      status: 409,
      code: RECON_ERROR_CODES.not_open,
      description: 'The break has ended already.',
    },
    {
      status: 409,
      code: RECON_ERROR_CODES.reason_not_allowed,
      description: 'The reason is not one of the `reasons` of the break.',
    },
    {
      status: 409,
      code: RECON_ERROR_CODES.no_offset,
      description:
        'No unused line of the same amount goes the other way, or the one named is not one of the `offsets` any more.',
    },
    {
      status: 403,
      code: RECON_ERROR_CODES.own_customer,
      description:
        "The break is about the caller's own customer account. Someone else has to end it.",
    },
  ],
})
