import type { OutboxEventInput } from '../outbox/events'
import {
  displayStateOf,
  type DisplayFacts,
  type TransferDisplayState,
} from '../transfers/display'

/**
 * Outbound webhooks: what another system is told, when a delivery is
 * tried again, and when it is given up. The signature and the call are
 * in src/server/integrations.
 */

/** What an endpoint can be told about. */
export const WEBHOOK_EVENT_TYPES = [
  'transfer.settled',
  'transfer.failed',
  'transfer.returned',
] as const
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number]

export const WEBHOOK_EVENT_LABELS: Record<WebhookEventType, string> = {
  'transfer.settled': 'A transfer settled',
  'transfer.failed': 'A transfer failed',
  'transfer.returned': 'A transfer was returned',
}

const TYPE_OF: Partial<Record<TransferDisplayState, WebhookEventType>> = {
  completed: 'transfer.settled',
  failed: 'transfer.failed',
  returned: 'transfer.returned',
}

/**
 * The event a transfer's state is told as, or null when nothing is told.
 *
 * It is asked of the state a customer is shown, never of the product's
 * own. So a withdrawal a person rejected after a hold is a failure like
 * any other, and a hold or a parked transfer makes no event at all.
 */
export function transferEventTypeOf(
  facts: DisplayFacts
): WebhookEventType | null {
  return TYPE_OF[displayStateOf(facts)] ?? null
}

/** The state each event tells, as a customer is shown it. */
export const STATE_OF_EVENT: Record<WebhookEventType, TransferDisplayState> = {
  'transfer.settled': 'completed',
  'transfer.failed': 'failed',
  'transfer.returned': 'returned',
}

/** The outbox events of this module, and the records they are about. */
export const INTEGRATION_OUTBOX = {
  /** A transfer reached a state another system is told about. */
  announce: 'integrations.announce',
  /** A delivery is due for a try. */
  deliver: 'integrations.deliver',
} as const

/** The aggregate of an announcement: the transfer, by its id. */
export const ANNOUNCEMENT_AGGREGATE = 'announcement'
export const DELIVERY_AGGREGATE = 'webhook_delivery'

/**
 * The outbox event that tells other systems a transfer reached `type`.
 * One per transfer and type: the id is derived from both, so a second
 * move to the same end, such as a settled deposit that was parked and
 * then left settled, appends nothing. The id is also the event's id in
 * the partner API and its `webhook-id`.
 *
 * `occurredAt` is when the move happened, on the app's clock. It is the
 * event's time, and its `timestamp` in a webhook.
 *
 * Its aggregate is not the transfer's, so it never holds back the
 * transfer's own events, nor waits for them.
 */
export function announcementEvent(
  transferId: string,
  type: WebhookEventType,
  occurredAt: Date
): OutboxEventInput {
  return {
    aggregateType: ANNOUNCEMENT_AGGREGATE,
    aggregateId: transferId,
    type: INTEGRATION_OUTBOX.announce,
    key: type,
    payload: { type, occurredAt: occurredAt.toISOString() },
  }
}

/** The outbox event of the `send`th try queued for a delivery. */
export function deliveryEvent(
  deliveryId: string,
  send: number
): OutboxEventInput {
  return {
    aggregateType: DELIVERY_AGGREGATE,
    aggregateId: deliveryId,
    type: INTEGRATION_OUTBOX.deliver,
    key: `send:${send}`,
    payload: { deliveryId, send },
  }
}

export const WEBHOOK_ENDPOINT_STATUSES = ['active', 'paused'] as const
export type WebhookEndpointStatus = (typeof WEBHOOK_ENDPOINT_STATUSES)[number]

/**
 * The most endpoints that can be active at once. Every event makes one
 * delivery for each, so this bounds what one event can set off.
 */
export const MAX_ACTIVE_WEBHOOK_ENDPOINTS = 10

export const WEBHOOK_DELIVERY_STATES = [
  /** Waiting for its first try, or for the next one. */
  'waiting',
  /** The endpoint answered with a 2xx. */
  'delivered',
  /** The last try failed. A person can send it again. */
  'failed',
] as const
export type WebhookDeliveryState = (typeof WEBHOOK_DELIVERY_STATES)[number]

/** How one try ended. A short reason, and never what the other side said. */
export const WEBHOOK_OUTCOMES = [
  'delivered',
  /** It answered with a status outside 200 to 299. */
  'http_status',
  /** It answered with a redirect, which is never followed. */
  'redirect',
  /** No answer within the deadline. */
  'timeout',
  /** The name in the URL did not resolve. */
  'name_not_found',
  /** The name resolves to an address inside a network. Nothing was sent. */
  'address_refused',
  /** The certificate was not accepted. */
  'tls',
  /** The connection was refused or dropped. */
  'connection',
  /** The URL is not one this version sends to. Nothing was sent. */
  'url_refused',
  /** The signing secret could not be read. Nothing was sent. */
  'secret_unreadable',
  /**
   * An error in this app stopped the try on every attempt the outbox
   * made at it, and the last one counted it as failed. It may have been
   * sent, since the error can come after the call.
   */
  'app_error',
] as const
export type WebhookOutcome = (typeof WEBHOOK_OUTCOMES)[number]

export const WEBHOOK_OUTCOME_LABELS: Record<WebhookOutcome, string> = {
  delivered: 'Delivered',
  http_status: 'The endpoint answered with an error',
  redirect: 'The endpoint answered with a redirect, which is not followed',
  timeout: 'No answer in time',
  name_not_found: 'The name in the URL did not resolve',
  address_refused:
    'The URL leads to an address that is not public. Nothing was sent',
  tls: 'The certificate was not accepted',
  connection: 'The connection failed',
  url_refused: 'The URL is not one this app sends to. Nothing was sent',
  secret_unreadable:
    'The signing secret could not be read. Rotate it. Nothing was sent',
  app_error: 'An error in this app stopped the try. It may have been sent',
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/**
 * The wait after each failed try. Eight tries over about a day and a
 * third. Each is the shortest wait: up to a tenth is added at random,
 * and the try itself waits for the next run of background work.
 */
export const WEBHOOK_RETRY_WAITS_MS = [
  MINUTE_MS,
  5 * MINUTE_MS,
  30 * MINUTE_MS,
  2 * HOUR_MS,
  5 * HOUR_MS,
  10 * HOUR_MS,
  14 * HOUR_MS,
] as const

/** How often a delivery is tried before it is given up. */
export const MAX_WEBHOOK_TRIES = WEBHOOK_RETRY_WAITS_MS.length + 1

/**
 * The wait after `tries` failed tries, or null when that was the last.
 * `random` is from 0 to 1, passed in to keep this pure.
 */
export function webhookRetryDelayMs(
  tries: number,
  random: number
): number | null {
  const wait = WEBHOOK_RETRY_WAITS_MS.at(Math.max(1, tries) - 1)
  return wait === undefined || tries >= MAX_WEBHOOK_TRIES
    ? null
    : Math.round(wait * (1 + 0.1 * Math.min(Math.max(random, 0), 1)))
}

export interface WebhookEventFacts {
  id: string
  type: WebhookEventType
  transferId: string
  customerId: string
  /** The state a customer is shown. */
  state: TransferDisplayState
  /** A decimal string with every decimal of the asset. */
  amount: string
  currency: string
  occurredAt: Date
}

/**
 * What an endpoint is sent, and what the events list of the partner API
 * shows for the same event: ids, the type, the state, the amount and the
 * time. Anything more is read from the partner API with a key, so a
 * body that ends up in the wrong place says little.
 */
export function webhookBody(event: WebhookEventFacts) {
  return {
    id: event.id,
    type: event.type,
    timestamp: event.occurredAt.toISOString(),
    data: {
      transferId: event.transferId,
      customerId: event.customerId,
      state: event.state,
      amount: event.amount,
      currency: event.currency,
    },
  }
}
