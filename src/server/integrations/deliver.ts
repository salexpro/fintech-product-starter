import 'server-only'

import { eq } from 'drizzle-orm'

import {
  webhookBody,
  webhookRetryDelayMs,
  type WebhookEventType,
} from '~domain/integrations/webhooks'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { Tx } from '~server/db/client'
import {
  integrationEvents,
  webhookAttempts,
  webhookDeliveries,
  webhookEndpoints,
} from '~server/db/schema'
import { demoMode } from '~server/demo/mode'
import { receiveInSink } from '~server/demo/webhook-sink'
import { getRouteRuntime } from '~server/http/runtime'
import type { OutboxEvent } from '~server/outbox/handlers'

import { openSecret, openSecretOrNull, SecretBoxError } from './secret-box'
import { sendWebhook, type SendResult } from './send'
import { signWebhook } from './signature'

/**
 * One try of a delivery: the handler of `integrations.deliver`, in the
 * outbox's `deliveries` lane (src/server/integrations/sweeper.ts).
 *
 * 1. Lock the delivery. A try whose turn has passed, because the
 *    delivery ended or was queued again since, does nothing.
 * 2. An endpoint that was paused meanwhile gets nothing. The delivery
 *    keeps waiting, and the sweeper queues it once the endpoint is
 *    active again.
 * 3. Build the body from the event, sign it with the endpoint's secret,
 *    and with the one before it while a rotation's overlap lasts and
 *    that one still opens.
 * 4. Send it (send.ts). In demo mode it goes to the sink inside the
 *    app instead, whatever the endpoint's URL says.
 * 5. Record the try, and either end the delivery or set when the next
 *    one is due. After the last try it is `failed`, and waits for a
 *    person to send it again.
 *
 * Anything else that throws, a bug or the database, fails the outbox's
 * attempt, and the outbox runs it again. Its last attempt records a
 * failed try with the outcome `app_error` instead of throwing, so the
 * event ends done, and the delivery goes on by its own schedule.
 *
 * The call happens before the transaction commits. If the worker stops
 * in between, the outbox runs the event again and the endpoint may get
 * the same webhook twice: the same `webhook-id`, which is what a
 * receiver tells a repeat by.
 */
const USER_AGENT = 'acme-webhooks/1'

function payloadOf(payload: Record<string, unknown>) {
  const { deliveryId, send } = payload
  if (typeof deliveryId !== 'string' || typeof send !== 'number') {
    throw new RangeError('A delivery event names its delivery and its send')
  }
  return { deliveryId, send }
}

type Endpoint = typeof webhookEndpoints.$inferSelect

/**
 * The secrets to sign with now: the endpoint's, and the old one in its
 * overlap. Throws SecretBoxError when the endpoint's own does not open.
 * An old one that does not open, sealed before AUTH_SECRET was
 * replaced, is left out, so the webhook goes out with the new one.
 */
export function signingSecretsOf(endpoint: Endpoint, now: Date): string[] {
  const secrets = [openSecret(endpoint.secretBox, endpoint.id)]
  if (
    endpoint.previousSecretBox &&
    endpoint.previousSecretUntil &&
    endpoint.previousSecretUntil.getTime() > now.getTime()
  ) {
    const previous = openSecretOrNull(endpoint.previousSecretBox, endpoint.id)
    if (previous !== null) secrets.push(previous)
  }
  return secrets
}

/** What a delivery handler knows of the outbox run it is in. */
export interface DeliveryRun {
  /**
   * The attempts the outbox makes at the event before it marks it
   * dead, read from the registry (registerIntegrationHandlers).
   */
  maxAttempts: number
}

/** The delivery an event's try is for, locked, while that try is still its turn. */
async function lockDelivery(tx: Tx, event: OutboxEvent) {
  const { deliveryId, send } = payloadOf(event.payload)
  const [delivery] = await tx
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.id, deliveryId))
    .for('update')
  return delivery?.state === 'waiting' && delivery.sends === send
    ? delivery
    : null
}

type Delivery = typeof webhookDeliveries.$inferSelect

export async function deliver(
  tx: Tx,
  event: OutboxEvent,
  run: DeliveryRun
): Promise<void> {
  try {
    // A savepoint of its own: after a failed statement in it, this
    // transaction can still record the try
    await tx.transaction((inner) => tryDelivery(inner, event))
  } catch (error) {
    // Thrown, the outbox runs it again later. On its last attempt the
    // try is counted as failed instead, so the delivery goes on by its
    // own schedule and never waits behind a dead event
    if (event.attempt < run.maxAttempts) throw error
    const delivery = await lockDelivery(tx, event)
    if (!delivery) return
    await recordTry(tx, delivery, {
      result: { outcome: 'app_error', statusCode: null, durationMs: 0 },
      twoSignatures: false,
      error,
    })
  }
}

async function tryDelivery(tx: Tx, event: OutboxEvent): Promise<void> {
  const delivery = await lockDelivery(tx, event)
  if (!delivery) return
  const deliveryId = delivery.id
  const [endpoint] = await tx
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.id, delivery.endpointId))
  if (endpoint.status !== 'active') return
  const [record] = await tx
    .select()
    .from(integrationEvents)
    .where(eq(integrationEvents.id, delivery.eventId))

  const now = getRouteRuntime().now()
  const body = JSON.stringify(
    webhookBody({
      ...record,
      amount: formatDecimal(record.amount, getAsset(record.asset).scale),
      currency: record.asset,
    })
  )

  let secrets: string[] = []
  let result: SendResult
  try {
    secrets = signingSecretsOf(endpoint, now)
  } catch (error) {
    if (!(error instanceof SecretBoxError)) throw error
  }
  if (secrets.length === 0) {
    result = { outcome: 'secret_unreadable', statusCode: null, durationMs: 0 }
  } else {
    const timestamp = Math.floor(now.getTime() / 1000)
    const headers = {
      'content-type': 'application/json',
      'user-agent': USER_AGENT,
      'webhook-id': record.id,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': signWebhook({
        id: record.id,
        timestamp,
        body,
        secrets,
      }),
    }
    result = demoMode()
      ? await receiveInSink(tx, {
          deliveryId,
          eventType: record.type as WebhookEventType,
          // The sink keeps the receiver's copy of the secret
          secret: secrets[0],
          headers,
          body,
          now,
        })
      : await sendWebhook({ url: endpoint.url, headers, body })
  }
  await recordTry(tx, delivery, {
    result,
    twoSignatures: secrets.length === 2,
  })
}

/**
 * Records a try, and either ends the delivery or sets when the next
 * one is due. After the last try it is `failed`, and waits for a person.
 */
async function recordTry(
  tx: Tx,
  delivery: Delivery,
  input: { result: SendResult; twoSignatures: boolean; error?: unknown }
): Promise<void> {
  const { result } = input
  const at = getRouteRuntime().now()
  const tries = delivery.tries + 1
  await tx.insert(webhookAttempts).values({
    deliveryId: delivery.id,
    outcome: result.outcome,
    statusCode: result.statusCode,
    durationMs: result.durationMs,
    twoSignatures: input.twoSignatures,
    at,
  })
  const wait =
    result.outcome === 'delivered'
      ? null
      : webhookRetryDelayMs(tries, Math.random())
  const ended = result.outcome === 'delivered' || wait === null
  await tx
    .update(webhookDeliveries)
    .set({
      tries,
      state:
        result.outcome === 'delivered'
          ? 'delivered'
          : ended
            ? 'failed'
            : 'waiting',
      nextAttemptAt: ended ? null : new Date(at.getTime() + (wait ?? 0)),
      finishedAt: ended ? at : null,
    })
    .where(eq(webhookDeliveries.id, delivery.id))

  if (result.outcome !== 'delivered') {
    // The endpoint by its id: a URL can hold a token in its query
    console.warn(
      JSON.stringify({
        event: 'webhook.delivery.failed',
        deliveryId: delivery.id,
        endpointId: delivery.endpointId,
        outcome: result.outcome,
        statusCode: result.statusCode,
        tries,
        given_up: ended,
        // Its name only. Each earlier attempt logged the whole error as
        // `outbox.handler.failed`
        ...(input.error === undefined
          ? {}
          : {
              error:
                input.error instanceof Error ? input.error.name : 'unknown',
            }),
      })
    )
  }
}
