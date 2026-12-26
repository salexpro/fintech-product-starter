import 'server-only'

import { z } from 'zod'

import { CONVERSION_STATES } from '~domain/conversions/conversion'
import {
  CONVERSION_GATE_REASONS,
  CONVERSION_OPS_ACTIONS,
  CONVERSION_OPS_ERROR_CODES,
  CONVERSION_POLL_NOTES,
} from '~domain/conversions/ops-gate'
import { CUSTOMER_STATUSES } from '~domain/customers/customer'
import {
  ORDER_BROKER_ERROR_CODES,
  ORDER_CANCEL_NOTES,
  ORDER_GATE_REASONS,
  ORDER_OPS_ACTIONS,
  ORDER_OPS_ERROR_CODES,
} from '~domain/orders/ops-gate'
import {
  ORDER_ERROR_CODES,
  ORDER_SIDES,
  ORDER_STATES,
} from '~domain/orders/order'
import { OUTBOX_STATUSES } from '~domain/outbox/events'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import { conversionDirectionSchema } from './conversions'
import { instrumentSymbolSchema } from './market'
import {
  orderFillSchema,
  orderSideSchema,
  orderStateSchema,
  orderTypeSchema,
} from './orders'
import {
  actionGateSchemas,
  auditTrailSchema,
  customerNameSchema,
  decimalAmountSchema,
  expectedVersionSchema,
  ledgerAheadProblem,
  ledgerPostingSchema,
  pageLimit,
  staleRecordProblem,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// Orders and conversions in the ops console: one area, read with
// ops:orders:read. Everything here is for staff. A customer never sees
// the notes, who acted or what the gate says.

/** Which records a list shows: the ones the sweeper left for a person, or all. */
export const OPS_LIST_VIEWS = ['all', 'stuck'] as const
export type OpsListView = (typeof OPS_LIST_VIEWS)[number]

const viewQuery = z.enum(OPS_LIST_VIEWS).optional()

const stuckSchema = z.enum(['polling_ended', 'held_back']).nullable().meta({
  id: 'OpsStuckReason',
  description:
    'Why the sweeper leaves the record for a person: `polling_ended` when it is no longer polled, `held_back` when a dead outbox event holds it back (for an order, only once it is past its end). Null when it is not stuck.',
})

const customerSchema = z
  .object({
    id: z.uuid(),
    userId: z.string(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    status: z.enum(CUSTOMER_STATUSES),
  })
  .meta({
    id: 'OpsRecordCustomer',
    description: 'The customer a record belongs to.',
  })

export const opsRecordEventSchema = z
  .object({
    eventId: z.uuid(),
    type: z.string().meta({ description: 'Such as order.poll.' }),
    status: z.enum(OUTBOX_STATUSES),
    attempts: z.int().min(0),
    nextAttemptAt: z.iso.datetime(),
    createdAt: z.iso.datetime(),
    processedAt: z.iso.datetime().nullable(),
  })
  .meta({
    id: 'OpsRecordEvent',
    description:
      'An outbox event of one record, without its payload or its last error. The outbox screen has the rest.',
  })

const cursorQuery = z.string().min(1).max(200).optional().meta({
  description: 'The `nextCursor` of the page before, for the same view.',
})

const nextCursorSchema = z.string().nullable().meta({
  description: 'Null on the last page.',
})

// Orders

export const orderCancelNoteSchema = z.enum(ORDER_CANCEL_NOTES).meta({
  id: 'OrderCancelNote',
  description: 'Why a person ends an order at the broker, from a fixed list.',
})

const { actions: orderOpsActionsSchema } = actionGateSchemas({
  name: 'OrderOps',
  record: 'the order',
  actions: ORDER_OPS_ACTIONS,
  reasons: ORDER_GATE_REASONS,
})

const opsOrderSummaryShape = {
  id: z.uuid(),
  customerId: z.uuid(),
  customerName: customerNameSchema,
  symbol: instrumentSymbolSchema,
  side: orderSideSchema,
  type: orderTypeSchema,
  quantity: decimalAmountSchema.meta({ description: 'Shares asked for.' }),
  filledQuantity: decimalAmountSchema.meta({
    description: 'Shares filled so far.',
  }),
  limitPrice: decimalAmountSchema.nullable(),
  worstPrice: decimalAmountSchema,
  lockedAmount: decimalAmountSchema.meta({
    description: 'Dollars a buy set aside. "0.00" for a sell.',
  }),
  filledAmount: decimalAmountSchema,
  state: orderStateSchema,
  reasonCode: z.string().nullable(),
  cancelRequested: z.boolean().meta({
    description: 'Whether the customer asked to cancel.',
  }),
  attempt: z.int().min(0).meta({
    description: 'How often the broker has been asked about it.',
  }),
  nextAttemptAt: z.iso.datetime().nullable(),
  pollingEndsAt: z.iso.datetime().meta({
    description:
      'When the sweeper stops asking the broker: two days after the order was placed.',
  }),
  stuck: stuckSchema,
  expiresAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  version: versionSchema,
}

export const opsOrderSummarySchema = z
  .object(opsOrderSummaryShape)
  .meta({ id: 'OpsOrderSummary', description: 'An order, as a list shows it.' })

export const opsOrderSchema = z
  .object({
    ...opsOrderSummaryShape,
    quotePrice: decimalAmountSchema,
    brokerReference: z.string().nullable().meta({
      description: "The broker's id for the order. Null until it took it.",
    }),
    customer: customerSchema,
    fills: z.array(orderFillSchema),
    timeline: z.array(timelineEntrySchema).meta({
      description: 'The moves of the order, oldest first, in words for ops.',
    }),
    postings: z.array(ledgerPostingSchema).nullable().meta({
      description:
        'The journals of the order and of its fills. Null for a caller whose roles do not read the ledger.',
    }),
    auditTrail: auditTrailSchema.nullable().meta({
      description: 'Null for a caller whose roles do not read the audit log.',
    }),
    events: z.array(opsRecordEventSchema).nullable().meta({
      description:
        "The outbox events of the order's aggregate, oldest first. Null for a caller whose roles do not read the outbox.",
    }),
    actions: orderOpsActionsSchema,
  })
  .meta({
    id: 'OpsOrder',
    description: 'An order, with what ops needs to understand and end it.',
  })

const orderIdParams = z.object({
  orderId: z.uuid().meta({ description: 'The id of the order.' }),
})

const orderNotFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description:
    'There is no order with this id, or it is about your own customer account.',
}

export const listOpsOrdersContract = defineContract({
  operationId: 'listOpsOrders',
  method: 'GET',
  path: '/api/ops/v1/orders',
  summary: 'Orders of every customer, a page at a time',
  description:
    'All orders come newest first. The stuck view has the orders the sweeper leaves for a person, by the rule it counts them with, oldest first. Every filter narrows the list. Pass `nextCursor` back as `cursor` for the next page. An order about your own customer account is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:orders:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {
    query: z.object({
      view: viewQuery.meta({
        description: '`all` (the default) or `stuck`.',
      }),
      state: z.enum(ORDER_STATES).optional(),
      side: z.enum(ORDER_SIDES).optional(),
      symbol: instrumentSymbolSchema.optional(),
      customerId: z.uuid().optional().meta({
        description: 'Only the orders of this customer.',
      }),
      orderId: z.uuid().optional().meta({
        description: 'Only the order with this id.',
      }),
      search: z.uuid().optional().meta({
        description:
          'The order with this id, or the orders of the customer with it.',
      }),
      cursor: cursorQuery,
      limit: pageLimit({ max: 100 }).meta({
        description: 'Orders per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of orders.',
      body: z.object({
        orders: z.array(opsOrderSummarySchema),
        nextCursor: nextCursorSchema,
      }),
    },
  },
})

export const getOpsOrderContract = defineContract({
  operationId: 'getOpsOrder',
  method: 'GET',
  path: '/api/ops/v1/orders/{orderId}',
  summary: 'One order, for ops',
  description:
    'The order, its customer and fills, its moves, the journals of the order and its fills, its audit trail, the outbox events of its aggregate, and whether the caller may end it at the broker now. An order about your own customer account answers 404, as one that does not exist.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:orders:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params: orderIdParams },
  responses: {
    200: { description: 'The order.', body: opsOrderSchema },
  },
  problems: [orderNotFound],
})

export const cancelOrderAtBrokerContract = defineContract({
  operationId: 'cancelOrderAtBroker',
  method: 'POST',
  path: '/api/ops/v1/orders/{orderId}/cancel-at-broker',
  summary: 'End a stuck order at the broker',
  description:
    'For an open order the sweeper has stopped asking about. Asks the broker to cancel it under the key `order-cancel:<orderId>`, the same as every other cancel of the order, so a cancel the broker already took is not sent twice, and takes in its answer: a fill that came first stands, and what is left of the lock comes back. Send the `version` you looked at as `expectedVersion`, and why, as a note from the fixed list. Needs a fresh step-up.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:orders:resolve',
  stepUp: 'ops:order:resolve',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: orderIdParams,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      note: orderCancelNoteSchema,
    }),
  },
  responses: {
    200: {
      description: 'The order, as the broker left it.',
      body: opsOrderSchema,
    },
  },
  problems: [
    orderNotFound,
    staleRecordProblem,
    ledgerAheadProblem,
    {
      status: 409,
      code: ORDER_ERROR_CODES.not_open,
      description:
        'The order has ended: filled, cancelled, rejected or expired.',
    },
    {
      status: 409,
      code: ORDER_OPS_ERROR_CODES.not_at_broker,
      description:
        'The order is still `created`: the broker has not taken it as far as this side knows. Its first event is what to look at.',
    },
    {
      status: 409,
      code: ORDER_OPS_ERROR_CODES.still_polled,
      description:
        'The sweeper still asks the broker about the order. The detail says how long that has left.',
    },
    {
      status: 502,
      code: ORDER_BROKER_ERROR_CODES.refused,
      description:
        'The broker refused the cancel, and asking again will not help. Nothing was changed here. When the broker took the cancel and refused only the read of the order after it, the detail says the cancel was sent, and that nothing reads the order again on its own: requeue its dead event if it has one, or ask an engineer.',
    },
    {
      status: 503,
      code: ORDER_BROKER_ERROR_CODES.unavailable,
      description:
        'The broker did not answer. Nothing was changed here, and sending the request again is safe. When the broker took the cancel and only the read of the order after it failed, the detail says the cancel was sent: sending again sends the same cancel under the same key and reads its answer.',
    },
  ],
})

// Conversions

export const conversionPollNoteSchema = z.enum(CONVERSION_POLL_NOTES).meta({
  id: 'ConversionPollNote',
  description:
    'Why a person has polling take a conversion up again, from a fixed list.',
})

const { actions: conversionOpsActionsSchema } = actionGateSchemas({
  name: 'ConversionOps',
  record: 'the conversion',
  actions: CONVERSION_OPS_ACTIONS,
  reasons: CONVERSION_GATE_REASONS,
})

const conversionStateSchema = z.enum(CONVERSION_STATES)

const opsConversionSummaryShape = {
  id: z.uuid(),
  customerId: z.uuid(),
  customerName: customerNameSchema,
  direction: conversionDirectionSchema,
  usdAmount: decimalAmountSchema.meta({ description: 'In dollars.' }),
  acusdAmount: decimalAmountSchema.meta({
    description: 'The same amount in ACUSD, with its six decimals.',
  }),
  state: conversionStateSchema,
  reasonCode: z.string().nullable(),
  attempt: z.int().min(0).meta({
    description: 'How often the issuer has been asked about it.',
  }),
  nextAttemptAt: z.iso.datetime().nullable(),
  pollingSince: z.iso.datetime().nullable().meta({
    description:
      'When polling started, or was last taken up again. Null before the issuer took the conversion.',
  }),
  pollingEndsAt: z.iso.datetime().nullable().meta({
    description:
      'When the sweeper stops asking the issuer: a day after `pollingSince`.',
  }),
  stuck: stuckSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  version: versionSchema,
}

export const opsConversionSummarySchema = z
  .object(opsConversionSummaryShape)
  .meta({
    id: 'OpsConversionSummary',
    description: 'A conversion, as a list shows it.',
  })

export const opsConversionSchema = z
  .object({
    ...opsConversionSummaryShape,
    issuerReference: z.string().nullable().meta({
      description: "The issuer's id for the request. Null until it took it.",
    }),
    customer: customerSchema,
    timeline: z.array(timelineEntrySchema).meta({
      description:
        'The moves of the conversion, oldest first, in words for ops.',
    }),
    postings: z.array(ledgerPostingSchema).nullable().meta({
      description:
        'The journals of the conversion. Null for a caller whose roles do not read the ledger.',
    }),
    auditTrail: auditTrailSchema.nullable().meta({
      description: 'Null for a caller whose roles do not read the audit log.',
    }),
    events: z.array(opsRecordEventSchema).nullable().meta({
      description:
        "The outbox events of the conversion's aggregate, oldest first. Null for a caller whose roles do not read the outbox.",
    }),
    actions: conversionOpsActionsSchema,
  })
  .meta({
    id: 'OpsConversion',
    description: 'A conversion, with what ops needs to understand it.',
  })

const conversionIdParams = z.object({
  conversionId: z.uuid().meta({ description: 'The id of the conversion.' }),
})

const conversionNotFound: RouteProblem = {
  status: 404,
  code: API_ERROR_CODES.not_found,
  description:
    'There is no conversion with this id, or it is about your own customer account.',
}

export const listOpsConversionsContract = defineContract({
  operationId: 'listOpsConversions',
  method: 'GET',
  path: '/api/ops/v1/conversions',
  summary: 'Conversions of every customer, a page at a time',
  description:
    'All conversions come newest first. The stuck view has the conversions the sweeper leaves for a person, by the rule it counts them with, oldest first. Every filter narrows the list. Pass `nextCursor` back as `cursor` for the next page. A conversion about your own customer account is never listed.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:orders:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {
    query: z.object({
      view: viewQuery.meta({
        description: '`all` (the default) or `stuck`.',
      }),
      state: conversionStateSchema.optional(),
      direction: conversionDirectionSchema.optional(),
      customerId: z.uuid().optional().meta({
        description: 'Only the conversions of this customer.',
      }),
      conversionId: z.uuid().optional().meta({
        description: 'Only the conversion with this id.',
      }),
      search: z.uuid().optional().meta({
        description:
          'The conversion with this id, or the conversions of the customer with it.',
      }),
      cursor: cursorQuery,
      limit: pageLimit({ max: 100 }).meta({
        description: 'Conversions per page, 25 by default.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of conversions.',
      body: z.object({
        conversions: z.array(opsConversionSummarySchema),
        nextCursor: nextCursorSchema,
      }),
    },
  },
})

export const getOpsConversionContract = defineContract({
  operationId: 'getOpsConversion',
  method: 'GET',
  path: '/api/ops/v1/conversions/{conversionId}',
  summary: 'One conversion, for ops',
  description:
    'The conversion, its customer, its moves, its journals, its audit trail, the outbox events of its aggregate, and whether the caller may have it polled again now. A conversion about your own customer account answers 404, as one that does not exist.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:orders:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: { params: conversionIdParams },
  responses: {
    200: { description: 'The conversion.', body: opsConversionSchema },
  },
  problems: [conversionNotFound],
})

export const pollConversionAgainContract = defineContract({
  operationId: 'pollConversionAgain',
  method: 'POST',
  path: '/api/ops/v1/conversions/{conversionId}/poll-again',
  summary: 'Have polling take a stuck conversion up again',
  description:
    'For a submitted conversion past its day of polling. Sets `pollingSince` to now and queues a poll at once, so the issuer is asked on the next run of background work and then for up to another day. It moves no money: only the issuer can say how the conversion ends. Send the `version` you looked at as `expectedVersion`, and why, as a note from the fixed list.',
  tag: 'Ops',
  auth: 'session',
  permission: 'ops:orders:resolve',
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: conversionIdParams,
    body: z.object({
      expectedVersion: expectedVersionSchema,
      note: conversionPollNoteSchema,
    }),
  },
  responses: {
    200: {
      description: 'The conversion, with polling taken up again.',
      body: opsConversionSchema,
    },
  },
  problems: [
    conversionNotFound,
    staleRecordProblem,
    {
      status: 409,
      code: CONVERSION_OPS_ERROR_CODES.not_submitted,
      description:
        'The conversion is not waiting for the issuer: it is still locked, or it ended.',
    },
    {
      status: 409,
      code: CONVERSION_OPS_ERROR_CODES.held_back,
      description:
        'A dead outbox event holds the conversion back. A poll would wait behind it forever: requeue the event from the outbox first.',
    },
    {
      status: 409,
      code: CONVERSION_OPS_ERROR_CODES.check_running,
      description:
        'An outbox event of the conversion is still being tried. Wait for it to end.',
    },
    {
      status: 409,
      code: CONVERSION_OPS_ERROR_CODES.still_polled,
      description:
        'The sweeper still asks the issuer about the conversion. The detail says how long that has left.',
    },
  ],
})
