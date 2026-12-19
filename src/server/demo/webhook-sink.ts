import 'server-only'

import { count, eq } from 'drizzle-orm'

import type { WebhookEventType } from '~domain/integrations/webhooks'
import type { Tx } from '~server/db/client'
import { demoWebhookReceipts } from '~server/db/schema'
import type { SendResult } from '~server/integrations/send'
import { verifyWebhook } from '~server/integrations/signature'

/**
 * Where every webhook goes in demo mode: a receiver inside the app. The
 * demo is open to anyone, and anyone can be an admin there, so no
 * delivery leaves the app, whatever URL a visitor gives an endpoint.
 *
 * It does what a receiver should: it checks the signature with its copy
 * of the secret, answers 401 when that fails and 200 when it holds, and
 * keeps what it received, so the console can show the whole path. To
 * show a retry too, it answers 503 to the first try of every
 * `transfer.returned`, and takes the next one.
 *
 * It writes in the transaction of the try, so a receipt exists if and
 * only if the try was recorded.
 */
export const SINK_DOWN_FOR: WebhookEventType = 'transfer.returned'

export async function receiveInSink(
  tx: Tx,
  input: {
    deliveryId: string
    eventType: WebhookEventType
    secret: string
    headers: Record<string, string>
    body: string
    now: Date
  }
): Promise<SendResult> {
  const started = performance.now()
  const [{ seen }] = await tx
    .select({ seen: count() })
    .from(demoWebhookReceipts)
    .where(eq(demoWebhookReceipts.deliveryId, input.deliveryId))
  const signatureChecked = verifyWebhook({
    secret: input.secret,
    headers: input.headers,
    body: input.body,
    now: input.now,
  })
  const answered = !signatureChecked
    ? 401
    : input.eventType === SINK_DOWN_FOR && seen === 0
      ? 503
      : 200
  await tx.insert(demoWebhookReceipts).values({
    deliveryId: input.deliveryId,
    webhookId: input.headers['webhook-id'],
    signatureChecked,
    answered,
    body: input.body.slice(0, 4096),
    receivedAt: input.now,
  })
  return {
    outcome: answered === 200 ? 'delivered' : 'http_status',
    statusCode: answered,
    durationMs: Math.round(performance.now() - started),
  }
}
