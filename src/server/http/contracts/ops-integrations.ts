import 'server-only'

import { z } from 'zod'

import {
  API_KEY_LIFETIMES,
  API_KEY_NAME_MAX,
  API_KEY_OVERLAPS,
  API_KEY_SCOPES,
  API_KEY_STATES,
} from '~domain/integrations/api-keys'
import {
  API_KEY_ACTIONS,
  INTEGRATION_ERROR_CODES,
  INTEGRATION_GATE_REASONS,
  WEBHOOK_DELIVERY_ACTIONS,
  WEBHOOK_ENDPOINT_ACTIONS,
} from '~domain/integrations/gate'
import { WEBHOOK_URL_MAX } from '~domain/integrations/webhook-url'
import {
  WEBHOOK_DELIVERY_STATES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_OUTCOMES,
} from '~domain/integrations/webhooks'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import {
  actionGateSchemas,
  auditTrailSchema,
  decimalAmountSchema,
  expectedVersionSchema,
  pageLimit,
  staleRecordProblem,
  versionSchema,
} from './shared'

// The integrations screens of the ops console: API keys, webhook
// endpoints and their deliveries. A secret is sent once, in the answer
// of the request that made it, and is null everywhere else, a replay
// of that request included (RouteResult.once in define-route.ts).

const READ_LIMIT = { limit: 120, windowSeconds: 60 }
const WRITE_LIMIT = { limit: 30, windowSeconds: 60 }

const cursorParam = z.string().min(1).max(200).optional().meta({
  description: 'The `nextCursor` of the page before.',
})
const nextCursorSchema = z.string().nullable().meta({
  description: 'Null on the last page.',
})

const personSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
})

const notFound = (record: string): RouteProblem => ({
  status: 404,
  code: API_ERROR_CODES.not_found,
  description: `There is no ${record} with this id.`,
})

const refusal = (code: string, description: string): RouteProblem => ({
  status: 409,
  code: code as RouteProblem['code'],
  description,
})

const forbiddenByGate: RouteProblem = {
  status: 403,
  code: API_ERROR_CODES.forbidden,
  description: "The caller's role does not hold the permission.",
}

const overlapSchema = z.enum(API_KEY_OVERLAPS).meta({
  description:
    'How long the old secret keeps working: `none` for a secret that leaked, or 1 or 24 hours for a system to move over.',
})

const secretOnceSchema = z.string().nullable().meta({
  description:
    'The new secret, in the answer of the request that made it and nowhere else. Null when the request is answered again from its idempotency record: the secret is never kept.',
})

// API keys

const apiKeyGate = actionGateSchemas({
  name: 'ApiKey',
  record: 'the API key',
  actions: API_KEY_ACTIONS,
  reasons: INTEGRATION_GATE_REASONS,
})

export const apiKeySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    prefix: z.string().meta({
      description:
        'The start of the key, shown so a person can tell keys apart. It opens nothing.',
    }),
    scopes: z.array(z.enum(API_KEY_SCOPES)),
    state: z.enum(API_KEY_STATES),
    createdBy: personSchema,
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime().nullable(),
    revokedAt: z.iso.datetime().nullable(),
    lastUsedAt: z.iso.datetime().nullable().meta({
      description: 'Within a minute: it is written at most once a minute.',
    }),
    previousValidUntil: z.iso.datetime().nullable().meta({
      description:
        'While a rotation overlaps: when the secret before the last rotation stops working.',
    }),
    version: versionSchema,
    actions: apiKeyGate.actions,
  })
  .meta({ id: 'ApiKey' })

const apiKeyWithSecretSchema = z.object({
  key: apiKeySchema,
  secret: secretOnceSchema,
})

/** A new key: what it may do is read with the key afterwards. */
const newApiKeySchema = z.object({
  key: apiKeySchema.omit({ actions: true }),
  secret: secretOnceSchema,
})

export const listApiKeysContract = defineContract({
  operationId: 'listApiKeys',
  method: 'GET',
  path: '/api/ops/v1/api-keys',
  summary: 'List API keys, newest first',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {
    query: z.object({ cursor: cursorParam, limit: pageLimit({ max: 100 }) }),
  },
  responses: {
    200: {
      description: 'A page of keys. Never a secret.',
      body: z.object({
        keys: z.array(apiKeySchema),
        nextCursor: nextCursorSchema,
      }),
    },
  },
})

export const getApiKeyContract = defineContract({
  operationId: 'getApiKey',
  method: 'GET',
  path: '/api/ops/v1/api-keys/{keyId}',
  summary: 'Read one API key',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: { params: z.object({ keyId: z.uuid() }) },
  responses: {
    200: {
      description: 'The key and its audit trail. Never a secret.',
      body: apiKeySchema.extend({ auditTrail: auditTrailSchema.nullable() }),
    },
  },
  problems: [notFound('API key')],
})

export const createApiKeyContract = defineContract({
  operationId: 'createApiKey',
  method: 'POST',
  path: '/api/ops/v1/api-keys',
  summary: 'Make an API key, and see its secret once',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:manage',
  stepUp: 'api_key:create',
  idempotent: true,
  resource: 'api_key',
  rateLimit: WRITE_LIMIT,
  request: {
    body: z.object({
      name: z.string().trim().min(1).max(API_KEY_NAME_MAX).meta({
        description: 'Which system uses it.',
      }),
      scopes: z
        .array(z.enum(API_KEY_SCOPES))
        .min(1)
        .max(API_KEY_SCOPES.length)
        .refine((scopes) => new Set(scopes).size === scopes.length, {
          message: 'Name each scope once.',
        }),
      expiresInDays: z
        .union(API_KEY_LIFETIMES.map((days) => z.literal(days)))
        .nullable()
        .meta({ description: 'The life of the key in days, or null.' }),
    }),
  },
  responses: {
    201: {
      description: 'The key was made.',
      body: newApiKeySchema,
    },
  },
})

export const rotateApiKeyContract = defineContract({
  operationId: 'rotateApiKey',
  method: 'POST',
  path: '/api/ops/v1/api-keys/{keyId}/rotate',
  summary: 'Give an API key a new secret, and see it once',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:manage',
  stepUp: 'api_key:rotate',
  idempotent: true,
  resource: null,
  rateLimit: WRITE_LIMIT,
  request: {
    params: z.object({ keyId: z.uuid() }),
    body: z.object({
      expectedVersion: expectedVersionSchema,
      overlap: overlapSchema,
    }),
  },
  responses: {
    200: {
      description: 'The key has a new secret.',
      body: apiKeyWithSecretSchema,
    },
  },
  problems: [
    notFound('API key'),
    forbiddenByGate,
    refusal(
      INTEGRATION_ERROR_CODES.key_not_active,
      'The key is revoked or expired.'
    ),
    staleRecordProblem,
  ],
})

export const revokeApiKeyContract = defineContract({
  operationId: 'revokeApiKey',
  method: 'POST',
  path: '/api/ops/v1/api-keys/{keyId}/revoke',
  summary: 'Revoke an API key, at once',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:manage',
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: WRITE_LIMIT,
  request: {
    params: z.object({ keyId: z.uuid() }),
    body: z.object({ expectedVersion: expectedVersionSchema }),
  },
  responses: {
    200: {
      description:
        'The key opens nothing from now on, with either of its secrets.',
      body: apiKeySchema,
    },
  },
  problems: [
    notFound('API key'),
    forbiddenByGate,
    refusal(
      INTEGRATION_ERROR_CODES.key_not_active,
      'The key is revoked or expired already.'
    ),
    staleRecordProblem,
  ],
})

// Webhook endpoints

const endpointGate = actionGateSchemas({
  name: 'WebhookEndpoint',
  record: 'the webhook endpoint',
  actions: WEBHOOK_ENDPOINT_ACTIONS,
  reasons: INTEGRATION_GATE_REASONS,
})

const eventTypesSchema = z
  .array(z.enum(WEBHOOK_EVENT_TYPES))
  .min(1)
  .max(WEBHOOK_EVENT_TYPES.length)
  .refine((types) => new Set(types).size === types.length, {
    message: 'Name each event once.',
  })

/** An endpoint's URL, which a viewer who only reads sees cut short. */
const endpointUrlSchema = z.string().meta({
  description:
    'The whole URL for a viewer who manages integrations. For one who only reads them, its path and query are shown as `/…`, since either can hold a token.',
})

export const webhookEndpointSchema = z
  .object({
    id: z.uuid(),
    url: endpointUrlSchema,
    eventTypes: z.array(z.enum(WEBHOOK_EVENT_TYPES)),
    status: z.enum(WEBHOOK_ENDPOINT_STATUSES),
    createdBy: personSchema,
    createdAt: z.iso.datetime(),
    previousSecretUntil: z.iso.datetime().nullable().meta({
      description:
        'While a rotation overlaps: until when every webhook is signed with the old secret too.',
    }),
    deliveries: z.object({
      waiting: z.int().min(0),
      failed: z.int().min(0),
    }),
    version: versionSchema,
    actions: endpointGate.actions,
  })
  .meta({ id: 'WebhookEndpoint' })

const endpointWithSecretSchema = z.object({
  endpoint: webhookEndpointSchema,
  secret: secretOnceSchema,
})

const newEndpointSchema = z.object({
  endpoint: webhookEndpointSchema.omit({ actions: true }),
  secret: secretOnceSchema,
})

const activeLimitProblem = refusal(
  INTEGRATION_ERROR_CODES.endpoint_limit,
  'As many endpoints are active as can be at once. Pause one first.'
)

export const listWebhookEndpointsContract = defineContract({
  operationId: 'listWebhookEndpoints',
  method: 'GET',
  path: '/api/ops/v1/webhooks',
  summary: 'List webhook endpoints, newest first',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {
    query: z.object({ cursor: cursorParam, limit: pageLimit({ max: 100 }) }),
  },
  responses: {
    200: {
      description: 'A page of endpoints. Never a secret.',
      body: z.object({
        endpoints: z.array(webhookEndpointSchema),
        nextCursor: nextCursorSchema,
      }),
    },
  },
})

export const getWebhookEndpointContract = defineContract({
  operationId: 'getWebhookEndpoint',
  method: 'GET',
  path: '/api/ops/v1/webhooks/{endpointId}',
  summary: 'Read one webhook endpoint',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: { params: z.object({ endpointId: z.uuid() }) },
  responses: {
    200: {
      description: 'The endpoint and its audit trail. Never a secret.',
      body: webhookEndpointSchema.extend({
        auditTrail: auditTrailSchema.nullable(),
      }),
    },
  },
  problems: [notFound('webhook endpoint')],
})

export const createWebhookEndpointContract = defineContract({
  operationId: 'createWebhookEndpoint',
  method: 'POST',
  path: '/api/ops/v1/webhooks',
  summary: 'Add a webhook endpoint, and see its signing secret once',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:manage',
  stepUp: 'webhook:manage',
  idempotent: true,
  resource: null,
  rateLimit: WRITE_LIMIT,
  request: {
    body: z.object({
      url: z
        .string()
        .max(WEBHOOK_URL_MAX + 100)
        .meta({
          description:
            'An https URL with no user name, password or fragment. Where it leads is checked at each delivery.',
        }),
      eventTypes: eventTypesSchema,
    }),
  },
  responses: {
    201: {
      description: 'The endpoint was added, and is active.',
      body: newEndpointSchema,
    },
  },
  problems: [activeLimitProblem],
})

export const rotateWebhookSecretContract = defineContract({
  operationId: 'rotateWebhookSecret',
  method: 'POST',
  path: '/api/ops/v1/webhooks/{endpointId}/rotate-secret',
  summary: 'Give a webhook endpoint a new signing secret, and see it once',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:manage',
  stepUp: 'webhook:manage',
  idempotent: true,
  resource: null,
  rateLimit: WRITE_LIMIT,
  request: {
    params: z.object({ endpointId: z.uuid() }),
    body: z.object({
      expectedVersion: expectedVersionSchema,
      overlap: overlapSchema,
    }),
  },
  responses: {
    200: {
      description:
        'The endpoint has a new secret. During the overlap every webhook carries a signature for each.',
      body: endpointWithSecretSchema,
    },
  },
  problems: [notFound('webhook endpoint'), forbiddenByGate, staleRecordProblem],
})

export const setWebhookEndpointStatusContract = defineContract({
  operationId: 'setWebhookEndpointStatus',
  method: 'POST',
  path: '/api/ops/v1/webhooks/{endpointId}/status',
  summary: 'Pause or resume a webhook endpoint',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:manage',
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: WRITE_LIMIT,
  request: {
    params: z.object({ endpointId: z.uuid() }),
    body: z.object({
      expectedVersion: expectedVersionSchema,
      status: z.enum(WEBHOOK_ENDPOINT_STATUSES),
    }),
  },
  responses: {
    200: {
      description:
        'Paused: nothing is sent, and events from the pause make no deliveries. Resumed: the deliveries that waited go out.',
      body: webhookEndpointSchema,
    },
  },
  problems: [
    notFound('webhook endpoint'),
    forbiddenByGate,
    refusal(
      INTEGRATION_ERROR_CODES.endpoint_active,
      'The endpoint is active already.'
    ),
    refusal(
      INTEGRATION_ERROR_CODES.endpoint_paused,
      'The endpoint is paused already.'
    ),
    activeLimitProblem,
    staleRecordProblem,
  ],
})

// Deliveries

const deliveryGate = actionGateSchemas({
  name: 'WebhookDelivery',
  record: 'the delivery',
  actions: WEBHOOK_DELIVERY_ACTIONS,
  reasons: INTEGRATION_GATE_REASONS,
})

const attemptSchema = z.object({
  outcome: z.enum(WEBHOOK_OUTCOMES),
  statusCode: z.int().nullable(),
  durationMs: z.int().min(0),
  twoSignatures: z.boolean(),
  at: z.iso.datetime(),
})

export const webhookDeliverySummarySchema = z
  .object({
    id: z.uuid(),
    endpointId: z.uuid(),
    event: z.object({
      id: z.uuid().meta({ description: 'Also the `webhook-id`.' }),
      type: z.enum(WEBHOOK_EVENT_TYPES),
      transferId: z.uuid(),
      amount: decimalAmountSchema,
      currency: z.string(),
      occurredAt: z.iso.datetime(),
    }),
    state: z.enum(WEBHOOK_DELIVERY_STATES),
    tries: z.int().min(0).meta({
      description: 'Tries of this round. Send again starts a new one.',
    }),
    maxTries: z.int().min(1),
    nextAttemptAt: z.iso.datetime().nullable(),
    lastAttempt: attemptSchema.nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'WebhookDeliverySummary' })

export const webhookDeliverySchema = webhookDeliverySummarySchema
  .extend({
    endpoint: z.object({
      id: z.uuid(),
      url: endpointUrlSchema,
      status: z.enum(WEBHOOK_ENDPOINT_STATUSES),
    }),
    attempts: z.array(attemptSchema).meta({
      description:
        'Every try, oldest first: the status, the time taken and a short reason. Never what the endpoint answered.',
    }),
    sink: z
      .array(
        z.object({
          receivedAt: z.iso.datetime(),
          signatureChecked: z.boolean(),
          answered: z.int(),
          body: z.string(),
        })
      )
      .nullable()
      .meta({
        description:
          "Demo mode only: what the demo's sink received, oldest first. Null outside it.",
      }),
    version: versionSchema,
    actions: deliveryGate.actions,
    auditTrail: auditTrailSchema.nullable(),
  })
  .meta({ id: 'WebhookDelivery' })

export const listWebhookDeliveriesContract = defineContract({
  operationId: 'listWebhookDeliveries',
  method: 'GET',
  path: '/api/ops/v1/webhooks/{endpointId}/deliveries',
  summary: 'List the deliveries of an endpoint, newest first',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: {
    params: z.object({ endpointId: z.uuid() }),
    query: z.object({
      state: z.enum(WEBHOOK_DELIVERY_STATES).optional(),
      cursor: cursorParam,
      limit: pageLimit({ max: 100 }),
    }),
  },
  responses: {
    200: {
      description: 'A page of deliveries.',
      body: z.object({
        deliveries: z.array(webhookDeliverySummarySchema),
        nextCursor: nextCursorSchema,
      }),
    },
  },
  problems: [notFound('webhook endpoint')],
})

export const getWebhookDeliveryContract = defineContract({
  operationId: 'getWebhookDelivery',
  method: 'GET',
  path: '/api/ops/v1/webhook-deliveries/{deliveryId}',
  summary: 'Read one delivery and every try of it',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:read',
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: READ_LIMIT,
  request: { params: z.object({ deliveryId: z.uuid() }) },
  responses: {
    200: { description: 'The delivery.', body: webhookDeliverySchema },
  },
  problems: [notFound('delivery')],
})

export const sendWebhookAgainContract = defineContract({
  operationId: 'sendWebhookAgain',
  method: 'POST',
  path: '/api/ops/v1/webhook-deliveries/{deliveryId}/send-again',
  summary: 'Send a delivery again, with a new round of tries',
  tag: 'Ops: integrations',
  auth: 'session',
  permission: 'ops:integrations:manage',
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: WRITE_LIMIT,
  request: {
    params: z.object({ deliveryId: z.uuid() }),
    body: z.object({ expectedVersion: expectedVersionSchema }),
  },
  responses: {
    200: {
      description:
        'The delivery waits for its first try of a new round, with the same `webhook-id`.',
      body: webhookDeliverySchema,
    },
  },
  problems: [
    notFound('delivery'),
    forbiddenByGate,
    refusal(
      INTEGRATION_ERROR_CODES.delivery_waiting,
      'The delivery is waiting to be sent already.'
    ),
    refusal(
      INTEGRATION_ERROR_CODES.endpoint_paused,
      'The endpoint is paused. Resume it first.'
    ),
    staleRecordProblem,
  ],
})
