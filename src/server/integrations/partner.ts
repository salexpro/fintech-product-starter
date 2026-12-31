import 'server-only'

import { asc, eq, sql } from 'drizzle-orm'

import {
  webhookBody,
  type WebhookEventType,
} from '~domain/integrations/webhooks'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { displayStateOf } from '~domain/transfers/display'
import type { Executor } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import { integrationEvents, transfers } from '~server/db/schema'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { invalidCursor } from '~server/orders/ops-shared'
import type { Transfer } from '~server/transfers/moves'
import { transferView } from '~server/transfers/read'

/**
 * What the partner API reads. A transfer goes through transferView, the
 * view its customer gets, and keeps only some of that: the state, the
 * amount and the public failure code. The product's own state, the
 * reason, a hold, the provider's reference, the bank account and the
 * address stay behind. So does a freeze of the account: a withdrawal it
 * stopped is `processing` here.
 */
export function partnerTransferOf(transfer: Transfer) {
  const view = transferView(transfer)
  return {
    id: view.id,
    customerId: transfer.customerId,
    kind: view.kind,
    rail: view.rail,
    currency: view.asset.code,
    amount: view.amount,
    state: displayStateOf(transfer),
    final: view.final,
    failureCode: view.failureCode,
    createdAt: view.createdAt,
    completedAt: view.completedAt,
  }
}

const TRANSFERS = 'partner-transfers'

export async function listPartnerTransfers(
  db: Executor,
  input: { cursor?: string; limit: number }
) {
  const cursor = input.cursor ? decodeCursor(input.cursor, TRANSFERS) : null
  if (input.cursor && !cursor) throw invalidCursor()
  const rows = await db
    .select()
    .from(transfers)
    .where(
      cursor
        ? sql`(${transfers.createdAt}, ${transfers.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
        : undefined
    )
    .orderBy(...newestFirst(transfers.createdAt, transfers.id))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    transfers: page.map(partnerTransferOf),
    nextCursor:
      rows.length > input.limit && last
        ? encodeCursor({ at: last.createdAt, id: last.id }, TRANSFERS)
        : null,
  }
}

export async function getPartnerTransfer(db: Executor, transferId: string) {
  const [row] = await db
    .select()
    .from(transfers)
    .where(eq(transfers.id, transferId))
  return row ? partnerTransferOf(row) : null
}

type EventRow = typeof integrationEvents.$inferSelect

/** An event as the list shows it: the body of its webhook. */
export function partnerEventOf(row: EventRow) {
  return webhookBody({
    ...row,
    type: row.type as WebhookEventType,
    amount: formatDecimal(row.amount, getAsset(row.asset).scale),
    currency: row.asset,
  })
}

const EVENTS = 'partner-events'

/**
 * The events after a cursor, in the order they were published. A
 * cursor names the last event read, and the page starts after its
 * position (see integrationEvents for why that order is safe).
 */
export async function listPartnerEvents(
  db: Executor,
  input: { after?: string; limit: number }
) {
  const cursor = input.after ? decodeCursor(input.after, EVENTS) : null
  if (input.after && !cursor) throw invalidCursor()
  let from = 0n
  if (cursor) {
    const [known] = await db
      .select({ position: integrationEvents.position })
      .from(integrationEvents)
      .where(eq(integrationEvents.id, cursor.id))
    if (!known) throw invalidCursor()
    from = known.position
  }
  const rows = await db
    .select()
    .from(integrationEvents)
    .where(sql`${integrationEvents.position} > ${from}`)
    .orderBy(asc(integrationEvents.position))
    .limit(input.limit + 1)
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    events: page.map(partnerEventOf),
    nextCursor: last
      ? encodeCursor({ at: last.occurredAt, id: last.id }, EVENTS)
      : (input.after ?? null),
    hasMore: rows.length > input.limit,
  }
}
