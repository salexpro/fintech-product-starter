import 'server-only'

import { z } from 'zod'

import { WEBHOOK_EVENT_TYPES } from '~domain/integrations/webhooks'
import { TRANSFER_DISPLAY_STATES } from '~domain/transfers/display'
import { TRANSFER_FAILURE_CODES } from '~domain/transfers/failure'
import { TRANSFER_KINDS, TRANSFER_RAILS } from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'
import { decimalAmountSchema, pageLimit } from './shared'

// The partner API: what another system of the business, such as an
// accounting system or a data pipeline, reads with an API key. It only
// reads. A transfer is shown as its customer sees it (transferView), so
// nothing about screening, holds or any other compliance fact is here:
// a held transfer is `in_review` and nothing more, and one that a freeze
// stopped is `processing`.

const LIMIT = { limit: 120, windowSeconds: 60 }

const cursorParam = z.string().min(1).max(200).optional().meta({
  description: 'The `nextCursor` of the page before.',
})

export const partnerTransferSchema = z
  .object({
    id: z.uuid(),
    customerId: z.uuid(),
    kind: z.enum(TRANSFER_KINDS),
    rail: z.enum(TRANSFER_RAILS),
    currency: z.string().meta({ description: 'USD or ACUSD.' }),
    amount: decimalAmountSchema,
    state: z.enum(TRANSFER_DISPLAY_STATES).meta({
      description:
        'The state the customer is shown. `in_review` says a person is looking at it, and never why. A withdrawal that stopped because the account was frozen is `processing` here.',
    }),
    final: z.boolean().meta({
      description: 'Whether the state can still change by itself.',
    }),
    failureCode: z.enum(TRANSFER_FAILURE_CODES).nullable().meta({
      description:
        'For a failed or returned transfer, the code its customer is shown.',
    }),
    createdAt: z.iso.datetime(),
    completedAt: z.iso.datetime().nullable(),
  })
  .meta({
    id: 'PartnerTransfer',
    description:
      'A deposit or a withdrawal, as its customer sees it. No names, no bank details, no addresses and no reasons.',
  })

export const partnerEventSchema = z
  .object({
    id: z.uuid().meta({
      description:
        'The same as the `webhook-id` of the webhooks that carried it. Use it to tell a repeat.',
    }),
    type: z.enum(WEBHOOK_EVENT_TYPES),
    timestamp: z.iso.datetime().meta({ description: 'When it happened.' }),
    data: z.object({
      transferId: z.uuid(),
      customerId: z.uuid(),
      state: z.enum(TRANSFER_DISPLAY_STATES),
      amount: decimalAmountSchema,
      currency: z.string(),
    }),
  })
  .meta({
    id: 'PartnerEvent',
    description:
      'Something that happened to a transfer. Exactly the body of the webhook that told it.',
  })

export const listPartnerTransfersContract = defineContract({
  operationId: 'listPartnerTransfers',
  method: 'GET',
  path: '/api/partner/v1/transfers',
  summary: 'List transfers, newest first',
  tag: 'Partner',
  auth: 'api_key',
  keyScope: 'transfers:read',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: LIMIT,
  request: {
    query: z.object({
      cursor: cursorParam,
      limit: pageLimit({ max: 100 }),
    }),
  },
  responses: {
    200: {
      description: 'A page of transfers.',
      body: z.object({
        transfers: z.array(partnerTransferSchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
})

export const getPartnerTransferContract = defineContract({
  operationId: 'getPartnerTransfer',
  method: 'GET',
  path: '/api/partner/v1/transfers/{transferId}',
  summary: 'Read one transfer',
  tag: 'Partner',
  auth: 'api_key',
  keyScope: 'transfers:read',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: LIMIT,
  request: { params: z.object({ transferId: z.uuid() }) },
  responses: {
    200: { description: 'The transfer.', body: partnerTransferSchema },
  },
  problems: [
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'There is no transfer with this id.',
    },
  ],
})

export const listPartnerEventsContract = defineContract({
  operationId: 'listPartnerEvents',
  method: 'GET',
  path: '/api/partner/v1/events',
  summary: 'List events, oldest first, to catch up on missed webhooks',
  description:
    'Keep the `nextCursor` of the last page and ask again with it later: it is never null once there is an event, so a system that was down reads what it missed, in order, and nothing twice.',
  tag: 'Partner',
  auth: 'api_key',
  keyScope: 'events:read',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: LIMIT,
  request: {
    query: z.object({
      after: cursorParam.meta({
        description:
          'A `nextCursor` from before. Left out, the list starts at the first event.',
      }),
      limit: pageLimit({ max: 100 }),
    }),
  },
  responses: {
    200: {
      description: 'The events after the cursor.',
      body: z.object({
        events: z.array(partnerEventSchema),
        nextCursor: z.string().nullable().meta({
          description:
            'Where to go on from: after the last event of this page, or the cursor sent when there was nothing new. Null only when there are no events yet.',
        }),
        hasMore: z.boolean().meta({
          description: 'Whether more events are waiting now.',
        }),
      }),
    },
  },
})
