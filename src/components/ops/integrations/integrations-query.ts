'use client'

import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, operations } from '~lib/api/schema.gen'

export type ApiKey = components['schemas']['ApiKey']
export type WebhookEndpoint = components['schemas']['WebhookEndpoint']
export type WebhookDelivery = components['schemas']['WebhookDelivery']
export type WebhookDeliverySummary =
  components['schemas']['WebhookDeliverySummary']

export type DeliveriesQuery = NonNullable<
  operations['listWebhookDeliveries']['parameters']['query']
>

const KEYS = '/api/ops/v1/api-keys'
const KEY = '/api/ops/v1/api-keys/{keyId}'
const ENDPOINTS = '/api/ops/v1/webhooks'
const ENDPOINT = '/api/ops/v1/webhooks/{endpointId}'
const DELIVERIES = '/api/ops/v1/webhooks/{endpointId}/deliveries'
const DELIVERY = '/api/ops/v1/webhook-deliveries/{deliveryId}'

export const apiKeysQueryOptions = (cursor?: string) =>
  $api.queryOptions(
    'get',
    KEYS,
    { params: { query: cursor ? { cursor } : {} } },
    readPolicy('listApiKeys')
  )

export const apiKeyQueryOptions = (keyId: string) =>
  $api.queryOptions(
    'get',
    KEY,
    { params: { path: { keyId } } },
    readPolicy('getApiKey')
  )

export const endpointsQueryOptions = (cursor?: string) =>
  $api.queryOptions(
    'get',
    ENDPOINTS,
    { params: { query: cursor ? { cursor } : {} } },
    readPolicy('listWebhookEndpoints')
  )

export const endpointQueryOptions = (endpointId: string) =>
  $api.queryOptions(
    'get',
    ENDPOINT,
    { params: { path: { endpointId } } },
    readPolicy('getWebhookEndpoint')
  )

export const deliveriesQueryOptions = (
  endpointId: string,
  query: DeliveriesQuery
) =>
  $api.queryOptions(
    'get',
    DELIVERIES,
    { params: { path: { endpointId }, query } },
    readPolicy('listWebhookDeliveries')
  )

export const deliveryQueryOptions = (deliveryId: string) =>
  $api.queryOptions(
    'get',
    DELIVERY,
    { params: { path: { deliveryId } } },
    readPolicy('getWebhookDelivery')
  )

/** The starts of the keys of the lists, to refresh them after a change. */
export const keyListsKey = ['get', KEYS] as const
export const endpointListsKey = ['get', ENDPOINTS] as const
export const deliveryListsKey = ['get', DELIVERIES] as const

export const KEY_STATE_PILLS = {
  active: { status: 'settled', label: 'Active' },
  expired: { status: 'pending', label: 'Expired' },
  revoked: { status: 'failed', label: 'Revoked' },
} as const satisfies Record<ApiKey['state'], { status: string; label: string }>

export const ENDPOINT_STATUS_PILLS = {
  active: { status: 'settled', label: 'Active' },
  paused: { status: 'held', label: 'Paused' },
} as const satisfies Record<
  WebhookEndpoint['status'],
  { status: string; label: string }
>

export const DELIVERY_STATE_PILLS = {
  waiting: { status: 'pending', label: 'Waiting' },
  delivered: { status: 'settled', label: 'Delivered' },
  failed: { status: 'failed', label: 'Failed' },
} as const satisfies Record<
  WebhookDeliverySummary['state'],
  { status: string; label: string }
>
