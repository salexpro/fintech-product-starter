import 'server-only'

import { z } from 'zod'

import {
  AUDIT_ACTOR_TYPES,
  AUDIT_ENTITY_TYPES,
  AUDIT_SEVERITIES,
} from '~domain/audit/types'
import { isAccountCode } from '~domain/ledger/accounts'
import { BUCKETS } from '~domain/ledger/buckets'
import { LEDGER_DIFFERENCES } from '~domain/ledger/stores'
import { isEventType, OUTBOX_STATUSES } from '~domain/outbox/events'
import {
  OUTBOX_EVENT_ACTIONS,
  OUTBOX_EVENT_GATE_REASONS,
  OUTBOX_OPS_ERROR_CODES,
  OUTBOX_REQUEUE_NOTES,
  OUTBOX_SWITCH_ACTIONS,
  OUTBOX_SWITCH_GATE_REASONS,
  OUTBOX_SWITCH_NOTES,
} from '~domain/outbox/ops-gate'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import {
  actionGateSchemas,
  auditTrailEntrySchema,
  auditTrailSchema,
  decimalAmountSchema,
  ledgerPostingSchema,
  pageLimit,
  staleRecordProblem,
} from './shared'

// The system screens of the ops console: the outbox and its switches,
// the ledger and the audit log. Everything here is for staff. Nothing
// sends a secret or a raw provider answer: an event's payload is sent
// as its ids, its last error in words (lastErrorInWords), and an audit
// row as the same safe summary a record's audit trail shows.

const READ_LIMIT = { limit: 120, windowSeconds: 60 }
const WRITE_LIMIT = { limit: 30, windowSeconds: 60 }

const cursorParam = z.string().min(1).max(200).optional().meta({
  description: 'The `nextCursor` of the page before.',
})

const nextCursorSchema = z.string().nullable().meta({
  description: 'Null on the last page.',
})

/** A link from a row to the ops page of the record it is about. */
const recordRefSchema = z
  .object({
    type: z.string().meta({
      description: 'The kind of record, such as transfer or order.',
    }),
    id: z.string(),
    opsPath: z.string().nullable().meta({
      description:
        'The page of the ops console that shows the record, or null when there is none.',
    }),
  })
  .meta({ id: 'OpsRecordRef' })

const personSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
})

// The outbox

export const outboxStatusSchema = z.enum(OUTBOX_STATUSES).meta({
  id: 'OutboxStatus',
  description:
    '`pending` while it waits for a drain or its next attempt, `processing` while a worker holds it, `done` once handled, and `dead` after its last attempt, until a person requeues it.',
})

/** What the list of events can be narrowed to. */
export const OUTBOX_LIST_STATUSES = [
  'unfinished',
  ...OUTBOX_STATUSES,
  'all',
] as const
export type OutboxListStatus = (typeof OUTBOX_LIST_STATUSES)[number]

const { actions: outboxEventActionsSchema } = actionGateSchemas({
  name: 'OutboxEvent',
  record: 'the event',
  actions: OUTBOX_EVENT_ACTIONS,
  reasons: OUTBOX_EVENT_GATE_REASONS,
})

const { actions: outboxSwitchActionsSchema } = actionGateSchemas({
  name: 'OutboxSwitch',
  record: 'the switch',
  actions: OUTBOX_SWITCH_ACTIONS,
  reasons: OUTBOX_SWITCH_GATE_REASONS,
})

export const outboxRequeueNoteSchema = z.enum(OUTBOX_REQUEUE_NOTES).meta({
  id: 'OutboxRequeueNote',
  description: 'Why a person requeues a dead event, from a fixed list.',
})

export const outboxSwitchNoteSchema = z.enum(OUTBOX_SWITCH_NOTES).meta({
  id: 'OutboxSwitchNote',
  description: 'Why a person turns a switch on or off, from a fixed list.',
})

const eventTypeSchema = z
  .string()
  .refine(isEventType, 'Not an event type, such as transfer.created.')

const outboxEventSummaryShape = {
  eventId: z.uuid(),
  type: z.string().meta({ description: 'Such as transfer.created.' }),
  aggregate: recordRefSchema.meta({
    description: 'The record the event is about.',
  }),
  status: outboxStatusSchema,
  attempts: z.int().min(0).meta({
    description: 'Handler runs that started. Being claimed is not one.',
  }),
  maxAttempts: z.int().min(1).meta({
    description: 'Runs before the event is marked dead.',
  }),
  nextAttemptAt: z.iso.datetime().meta({
    description: 'When a drain may run it next, while it is pending.',
  }),
  createdAt: z.iso.datetime(),
  processedAt: z.iso.datetime().nullable(),
}

export const outboxEventSummarySchema = z.object(outboxEventSummaryShape).meta({
  id: 'OutboxEventSummary',
  description: 'An event, as a list shows it.',
})

export const outboxEventSchema = z
  .object({
    ...outboxEventSummaryShape,
    handled: z.boolean().meta({
      description:
        'Whether this version of the code has a handler for the type. A drain never claims an event without one.',
    }),
    claimedAt: z.iso.datetime().nullable(),
    startedAt: z.iso.datetime().nullable(),
    lastError: z.string().nullable().meta({
      description:
        "The last failure in words: its first line, never a stack trace or a query's parameters. A failed provider call reads as a sentence with its code, never as what the provider said.",
    }),
    payloadIds: z.array(z.object({ key: z.string(), value: z.string() })).meta({
      description:
        'The ids in the payload, such as orderId. Nothing else of the payload is sent.',
    }),
    retryWindow: z
      .object({
        shortestMinutes: z.int().min(0),
        longestMinutes: z.int().min(0),
      })
      .meta({
        description:
          'How long a fresh set of attempts keeps failing before the event is dead again: what a requeue without a fix costs.',
      }),
    requeues: z.int().min(0).meta({
      description: 'Times a person requeued it after it died.',
    }),
    version: z.int().min(1).meta({
      description:
        'Stands in for a row version, which an event does not have: `requeues * 4 * (maxAttempts + 1) + attempts * 4 + rank + 1`, with the rank 0 for pending, 1 for processing, 2 for done and 3 for dead. It changes when a drain moves the event, and each requeue takes it above every earlier number, so an event that died again never reads as the copy before. Send it back as `expectedVersion` to requeue.',
    }),
    actions: outboxEventActionsSchema,
    auditTrail: auditTrailSchema.nullable().meta({
      description:
        'When it died and who requeued it, oldest first. Null for a role that does not read the audit log.',
    }),
  })
  .meta({ id: 'OutboxEvent', description: 'An event, with what ops needs.' })

export const outboxSwitchSchema = z
  .object({
    key: z.string().meta({
      description:
        '`outbox_paused` for the emergency stop, or `outbox_handler_paused:<event type>`.',
    }),
    kind: z.enum(['emergency_stop', 'handler']),
    eventType: z.string().nullable().meta({
      description: 'The event type a handler switch pauses.',
    }),
    label: z.string(),
    stops: z.string().meta({ description: 'What stops while it is on.' }),
    on: z.boolean(),
    changedBy: personSchema.nullable().meta({
      description: 'Who set it last. Null for a switch nobody has set.',
    }),
    changedAt: z.iso.datetime().nullable(),
    version: z.int().min(0).meta({
      description:
        'Goes up by one every time the switch changes, and is 0 for a switch nobody has set. Send it back as `expectedVersion`.',
    }),
    actions: outboxSwitchActionsSchema,
  })
  .meta({ id: 'OutboxSwitch', description: 'A switch of background work.' })

const statusCountsShape = {
  pending: z.int().min(0),
  processing: z.int().min(0),
  done: z.int().min(0),
  dead: z.int().min(0),
}

export const outboxSummarySchema = z
  .object({
    counts: z.object(statusCountsShape),
    byType: z
      .array(
        z.object({
          type: z.string(),
          handled: z.boolean(),
          ...statusCountsShape,
        })
      )
      .meta({ description: 'The same counts per event type, by type.' }),
    oldestPending: z
      .object({
        eventId: z.uuid(),
        type: z.string(),
        createdAt: z.iso.datetime(),
        ageSeconds: z.int().min(0),
      })
      .nullable()
      .meta({
        description: 'The pending event that was appended first, if any.',
      }),
    handlerTypes: z.array(z.string()).meta({
      description: 'The event types this version of the code handles.',
    }),
    switches: z.array(outboxSwitchSchema).meta({
      description: 'The emergency stop first, then one switch per handler.',
    }),
  })
  .meta({ id: 'OutboxSummary' })

const eventIdParams = z.object({
  eventId: z.uuid().meta({ description: 'The `eventId` of the event.' }),
})

const eventNotFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description:
    'There is no event with this id, or it is about your own customer account.',
}

export const getOutboxSummaryContract = defineContract({
  operationId: 'getOutboxSummary',
  method: 'GET',
  path: '/api/ops/v1/outbox/summary',
  summary: 'How the outbox stands',
  description:
    'Events by status and by type, how long the oldest pending one has waited, and the switches. Events of your own customer account are not counted.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:outbox:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {},
  responses: {
    200: { description: 'The summary.', body: outboxSummarySchema },
  },
})

export const listOutboxEventsContract = defineContract({
  operationId: 'listOutboxEvents',
  method: 'GET',
  path: '/api/ops/v1/outbox/events',
  summary: 'Outbox events, a page at a time',
  description:
    'Dead events first, then the others oldest first, in the order they were appended. Pass `nextCursor` back as `cursor` for the next page. An event of your own customer account is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:outbox:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {
    query: z.object({
      status: z.enum(OUTBOX_LIST_STATUSES).optional().meta({
        description:
          '`unfinished` (the default) for every event that is not done, one status, or `all`.',
      }),
      type: eventTypeSchema.optional().meta({
        description: 'One event type, such as transfer.created.',
      }),
      aggregateType: z
        .string()
        .regex(/^[a-z][a-z0-9_]{0,63}$/)
        .optional()
        .meta({ description: 'The kind of record, such as transfer.' }),
      aggregateId: z.string().trim().min(1).max(200).optional().meta({
        description: 'The id of one record, in full.',
      }),
      cursor: cursorParam,
      limit: pageLimit({ max: 100 }).meta({
        description: 'Events per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of events.',
      body: z.object({
        events: z.array(outboxEventSummarySchema),
        nextCursor: nextCursorSchema,
      }),
    },
  },
})

export const getOutboxEventContract = defineContract({
  operationId: 'getOutboxEvent',
  method: 'GET',
  path: '/api/ops/v1/outbox/events/{eventId}',
  summary: 'One outbox event',
  description:
    'The event, the record it is about, its attempts and its last error in words, the ids of its payload, and whether the caller may requeue it now.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:outbox:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: { params: eventIdParams },
  responses: { 200: { description: 'The event.', body: outboxEventSchema } },
  problems: [eventNotFound],
})

export const requeueOutboxEventContract = defineContract({
  operationId: 'requeueOutboxEvent',
  method: 'POST',
  path: '/api/ops/v1/outbox/events/{eventId}/requeue',
  summary: 'Requeue a dead event',
  description:
    'Puts a dead event back with a fresh set of attempts, and frees the events of its record that wait behind it. Fix the cause first: without a fix it uses another hour or two of attempts and dies again. Send the `version` you looked at as `expectedVersion`, and why, as a note from the fixed list.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:outbox:manage',
  stepUp: 'ops:outbox:requeue',
  idempotent: true,
  resource: null,
  rateLimit: WRITE_LIMIT,
  request: {
    params: eventIdParams,
    body: z.object({
      note: outboxRequeueNoteSchema,
      expectedVersion: z.int().min(1).meta({
        description:
          'The `version` the event had when it was loaded. If a drain or a requeue has moved it since, the request is refused with STALE_RECORD and nothing is changed.',
      }),
    }),
  },
  responses: {
    200: { description: 'The event, pending again.', body: outboxEventSchema },
  },
  problems: [
    eventNotFound,
    staleRecordProblem,
    {
      status: 409,
      code: OUTBOX_OPS_ERROR_CODES.event_not_dead,
      description:
        'The event is not dead. It runs again by itself, or it has run.',
    },
    {
      status: 409,
      code: OUTBOX_OPS_ERROR_CODES.event_not_handled,
      description:
        'This version of the code has no handler for the type, so a requeued event would wait for ever. Release one first.',
    },
  ],
})

export const listOutboxSwitchesContract = defineContract({
  operationId: 'listOutboxSwitches',
  method: 'GET',
  path: '/api/ops/v1/switches',
  summary: 'The switches of background work',
  description:
    'The emergency stop, which stops every drain and sweeper, and one pause per event type that has a handler.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:outbox:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {},
  responses: {
    200: {
      description: 'Every switch the code knows.',
      body: z.object({ switches: z.array(outboxSwitchSchema) }),
    },
  },
})

export const setOutboxSwitchContract = defineContract({
  operationId: 'setOutboxSwitch',
  method: 'PUT',
  path: '/api/ops/v1/switches/{key}',
  summary: 'Turn a switch on or off',
  description:
    'Sets one switch the code knows, and records who did it and why. A drain reads the switches before each batch, so a stop takes effect within one batch on every worker. Send the `version` you looked at as `expectedVersion`.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:outbox:manage',
  stepUp: 'ops:outbox:switch',
  idempotent: true,
  resource: null,
  rateLimit: WRITE_LIMIT,
  request: {
    params: z.object({
      key: z.string().min(1).max(200).meta({
        description:
          '`outbox_paused`, or `outbox_handler_paused:<event type>`.',
      }),
    }),
    body: z.object({
      value: z.boolean().meta({ description: 'True to turn it on.' }),
      note: outboxSwitchNoteSchema,
      expectedVersion: z.int().min(0).meta({
        description:
          'The `version` the switch had when it was loaded, 0 for one nobody has set. If it has changed since, the request is refused with STALE_RECORD.',
      }),
    }),
  },
  responses: {
    200: { description: 'The switch, as set.', body: outboxSwitchSchema },
  },
  problems: [
    {
      status: 404,
      code: OUTBOX_OPS_ERROR_CODES.switch_unknown,
      description:
        'No switch of that name exists in this version of the code. Only the emergency stop and the pause of a type that has a handler can be set.',
    },
    staleRecordProblem,
  ],
})

// The ledger

/** An amount that can be below zero, such as a difference. */
const signedAmountSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d*)(\.\d+)?$/)
  .meta({
    id: 'SignedAmount',
    description:
      'An amount as a decimal string with every decimal of its asset, with a minus sign when it is below zero. Never a number.',
    example: '-12.50',
  })

const accountRefSchema = z.object({
  code: z.string().meta({ description: 'cust:<customer id> or plat:<name>.' }),
  name: z.string(),
})

const bucketRefSchema = z.object({
  code: z.enum(BUCKETS),
  name: z.string(),
})

const ledgerDifferenceSchema = z.object({
  type: z.enum(LEDGER_DIFFERENCES),
  description: z.string().meta({ description: 'What happened, in words.' }),
  whatToDo: z.string(),
  count: z.int().min(1).meta({
    description: 'How many journals, those that are not listed included.',
  }),
  journals: z
    .array(
      z.object({
        kind: z.string().meta({ description: 'Such as withdrawal.locked.' }),
        reference: z.string().meta({
          description:
            'The record it happened to: a transfer, an order, a fill. For the lock of a lost request there is none.',
        }),
        foundAt: z.iso.datetime(),
        isStuck: z.boolean().meta({
          description: 'Open for ten minutes or more, so it needs a person.',
        }),
      })
    )
    .meta({
      description: 'The oldest first. At most 100 over all differences.',
    }),
})

/** TigerBeetle against the register of its journals in Postgres. */
const ledgerComparisonSchema = z.object({
  comparedAt: z.iso.datetime().nullable().meta({
    description:
      'When background work last compared TigerBeetle with Postgres to the end. Null before the first time.',
  }),
  differences: z.array(ledgerDifferenceSchema).meta({
    description:
      'The journals the two did not agree on then and that are still open, by what is wrong with them.',
  }),
})

export const ledgerHealthSchema = z
  .object({
    balanced: z.boolean().meta({
      description:
        'True when every asset and every journal balances and every balance agrees with its entries. With the ledger in TigerBeetle, also only when no difference is open.',
    }),
    summary: z.string().meta({ description: 'The answer in a sentence.' }),
    assetImbalances: z.array(
      z.object({ asset: z.string(), net: signedAmountSchema })
    ),
    unbalancedJournals: z
      .array(
        z.object({
          journalId: z.string(),
          asset: z.string(),
          net: signedAmountSchema,
        })
      )
      .meta({
        description:
          'Journals whose entries do not balance for an asset, at most 100. With 100, there may be more, and the summary says at least 100.',
      }),
    balanceMismatches: z
      .array(
        z.object({
          account: accountRefSchema,
          asset: z.string(),
          bucket: bucketRefSchema,
          cached: signedAmountSchema.meta({
            description:
              'What the ledger says the bucket holds: its balance row, or TigerBeetle.',
          }),
          entries: signedAmountSchema.meta({
            description: 'What the entries of that bucket add up to.',
          }),
          description: z.string(),
        })
      )
      .meta({
        description:
          'Balances that the entries disagree with, at most 100. With 100, there may be more, and the summary says at least 100.',
      }),
  })
  .extend({
    tigerBeetle: ledgerComparisonSchema.optional().meta({
      description: 'Only when the ledger is in TigerBeetle.',
    }),
  })
  .meta({ id: 'LedgerHealth' })

export const journalSummarySchema = z
  .object({
    id: z.string(),
    kind: z.string().meta({ description: 'Such as deposit.settled.' }),
    reference: z.string().meta({
      description: 'The record it happened to: a transfer, an order, a fill.',
    }),
    postedAt: z.iso.datetime(),
    memo: z.string().nullable(),
    reversesJournalId: z.string().nullable(),
    amounts: z
      .array(z.object({ asset: z.string(), amount: decimalAmountSchema }))
      .meta({
        description:
          'What it moved per asset: its largest posting. A journal that posts one amount to two pairs of accounts shows it once. The journal itself has every posting.',
      }),
  })
  .meta({ id: 'JournalSummary', description: 'A journal, as a list shows it.' })

export const journalSchema = ledgerPostingSchema
  .extend({
    reversedBy: z.string().nullable().meta({
      description: 'The journal that undid this one, if any.',
    }),
  })
  .meta({ id: 'Journal', description: 'A journal and its entries.' })

const journalKindSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/)
  .max(96)

export const getLedgerHealthContract = defineContract({
  operationId: 'getLedgerHealth',
  method: 'GET',
  path: '/api/ops/v1/ledger/health',
  summary: 'Whether the ledger agrees with itself',
  description:
    'Checks every entry: each asset and each journal must balance, and each balance must equal the sum of its entries. It reads the whole ledger, so it is not fast.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:ledger:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 20, windowSeconds: 60 },
  request: {},
  responses: { 200: { description: 'The check.', body: ledgerHealthSchema } },
})

export const listJournalsContract = defineContract({
  operationId: 'listJournals',
  method: 'GET',
  path: '/api/ops/v1/ledger/journals',
  summary: 'Ledger journals, a page at a time',
  description:
    'Newest first. Pass `nextCursor` back as `cursor` for the next page. A journal with an entry on your own customer account is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:ledger:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {
    query: z.object({
      kind: journalKindSchema.optional().meta({
        description:
          'One kind, such as deposit.settled, with its reverts, or the first word of one, such as deposit, for all of them.',
      }),
      reference: z.string().trim().min(1).max(200).optional().meta({
        description: 'The record, in full: a transfer, an order, a fill.',
      }),
      account: z
        .string()
        .refine(isAccountCode, 'Not an account code, such as plat:bank.')
        .optional()
        .meta({ description: 'Journals with an entry on this account.' }),
      cursor: cursorParam,
      limit: pageLimit({ max: 100 }).meta({
        description: 'Journals per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of journals.',
      body: z.object({
        journals: z.array(journalSummarySchema),
        nextCursor: nextCursorSchema,
      }),
    },
  },
})

export const getJournalContract = defineContract({
  operationId: 'getJournal',
  method: 'GET',
  path: '/api/ops/v1/ledger/journals/{journalId}',
  summary: 'One ledger journal',
  description:
    'The journal and its entries, debits first, with each account and bucket in words.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:ledger:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {
    params: z.object({
      journalId: z.uuid().meta({ description: 'The id of the journal.' }),
    }),
  },
  responses: { 200: { description: 'The journal.', body: journalSchema } },
  problems: [
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description:
        'There is no journal with this id, or it has an entry on your own customer account.',
    },
  ],
})

// The audit log

/**
 * A time to narrow the log by: an ISO time from 1970 to the end of
 * 9999, the years a row of this product can have, as the shared cursor
 * codec reads them (src/server/http/cursor.ts). Postgres refuses a
 * year 0, which a plain ISO time allows.
 */
const EARLIEST_ROW_TIME = Date.UTC(1970, 0, 1)
const LATEST_ROW_TIME = Date.UTC(9999, 11, 31, 23, 59, 59, 999)
const rowTimeSchema = z.iso.datetime().refine((text) => {
  const time = Date.parse(text)
  return time >= EARLIEST_ROW_TIME && time <= LATEST_ROW_TIME
}, 'A time from 1970 to 9999.')

const auditTargetSchema = recordRefSchema.meta({
  description: 'The record the row is about.',
})

export const auditEntrySummarySchema = auditTrailEntrySchema
  .omit({ changes: true, people: true })
  .extend({ target: auditTargetSchema })
  .meta({
    id: 'AuditEntrySummary',
    description: 'An audit row, as a list shows it.',
  })

export const auditEntrySchema = auditTrailEntrySchema
  .extend({ target: auditTargetSchema })
  .meta({
    id: 'AuditEntry',
    description:
      'An audit row, with the same safe summary of what changed that a record shows.',
  })

export const listAuditEntriesContract = defineContract({
  operationId: 'listAuditEntries',
  method: 'GET',
  path: '/api/ops/v1/audit',
  summary: 'The audit log, a page at a time',
  description:
    'Newest first. Every filter narrows the list. Pass `nextCursor` back as `cursor` for the next page. A row about your own customer account is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:audit:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {
    query: z.object({
      actorType: z.enum(AUDIT_ACTOR_TYPES).optional().meta({
        description: 'Who acted: a customer, staff, an API key or the system.',
      }),
      actorId: z.string().trim().min(1).max(200).optional().meta({
        description: 'The user id of the person who acted.',
      }),
      action: z
        .string()
        .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/)
        .max(96)
        .optional()
        .meta({ description: 'One action, such as outbox.event.requeued.' }),
      targetType: z.enum(AUDIT_ENTITY_TYPES).optional().meta({
        description: 'The kind of record, such as transfer.',
      }),
      targetId: z.string().trim().min(1).max(200).optional().meta({
        description: 'The id of one record, in full.',
      }),
      minSeverity: z.enum(AUDIT_SEVERITIES).optional().meta({
        description: 'This severity and the ones above it.',
      }),
      from: rowTimeSchema.optional().meta({
        description: 'Rows at this time or later.',
      }),
      to: rowTimeSchema.optional().meta({
        description: 'Rows before this time.',
      }),
      cursor: cursorParam,
      limit: pageLimit({ max: 100 }).meta({
        description: 'Rows per page, 50 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of rows.',
      body: z.object({
        entries: z.array(auditEntrySummarySchema),
        nextCursor: nextCursorSchema,
      }),
    },
  },
})

export const getAuditEntryContract = defineContract({
  operationId: 'getAuditEntry',
  method: 'GET',
  path: '/api/ops/v1/audit/{auditId}',
  summary: 'One audit row',
  description:
    'Who did what, to which record, and the fields that are safe to show, before and after.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:audit:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {
    params: z.object({
      auditId: z
        .string()
        .regex(/^[1-9]\d{0,18}$/)
        .meta({ description: 'The id of the row.' }),
    }),
  },
  responses: { 200: { description: 'The row.', body: auditEntrySchema } },
  problems: [
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description:
        'There is no audit row with this id, or it is about your own customer account.',
    },
  ],
})
