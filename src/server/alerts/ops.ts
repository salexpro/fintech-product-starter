import 'server-only'

import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm'
import type { z } from 'zod'

import { alertGate } from '~domain/alerts/gate'
import { nextReminderAt } from '~domain/alerts/lifecycle'
import { watchedLines } from '~domain/alerts/watched'
import { severityOf, wordsFor } from '~domain/alerts/words'
import type { Permission } from '~domain/authz/permissions'
import { API_ERROR_CODES } from '~lib/api/problem'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Executor, Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import { alertMessages, alerts, alertWatch } from '~server/db/schema'
import type {
  AlertListView,
  alertSchema,
  alertWatchSchema,
} from '~server/http/contracts/ops-alerts'
import { decodeCursor, encodeCursor } from '~server/http/cursor'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { getRouteRuntime } from '~server/http/runtime'
import { usersById } from '~server/ops/people'
import { alertsProvider } from '~server/providers/alerts'

import { limitTx } from './limits'
import { readPlatform } from './reading'
import { hasWaitedForLong } from './send'
import { isLookDue, problemOf, type AlertRow } from './watch'

/** What the ops console reads of the alerts, and the one thing it can do. */

export type AlertBody = z.input<typeof alertSchema>
export type AlertWatchBody = z.input<typeof alertWatchSchema>

const PAGE_SIZE = 25
const PAST = 'alerts:past'

export interface AlertViewer {
  id: string
  permissions: readonly Permission[]
}

const iso = (at: Date | null) => at?.toISOString() ?? null

/**
 * What was said about these alerts: the latest message of each kind, and how
 * often one of that kind was written. Only a reminder is written again, and
 * a hundred of them say no more than the last.
 */
async function saidAbout(db: Executor, alertIds: readonly string[]) {
  const { alertId, kind, id } = alertMessages
  const rows = await db
    .selectDistinctOn([alertId, kind], {
      ...getTableColumns(alertMessages),
      times: sql<number>`(count(*) over (partition by ${alertId}, ${kind}))::int`,
    })
    .from(alertMessages)
    .where(inArray(alertId, [...alertIds]))
    .orderBy(alertId, kind, desc(id))
  return rows.sort((a, b) => Number(b.id - a.id))
}

/** Rows as the API sends them: with their messages, and names for ids. */
async function bodiesOf(
  db: Executor,
  rows: readonly AlertRow[],
  viewer: AlertViewer,
  auth: AuthAdapter
): Promise<AlertBody[]> {
  if (rows.length === 0) return []
  const said = await saidAbout(
    db,
    rows.map(({ id }) => id)
  )
  const users = await usersById(
    db,
    auth,
    rows.map(({ takenBy }) => takenBy)
  )
  return rows.map((row) => {
    const { title, detail, todo, screen } = wordsFor(problemOf(row))
    return {
      id: row.id,
      check: row.check,
      subject: row.subject,
      severity: severityOf(row),
      title,
      detail,
      todo,
      screen,
      openedAt: row.openedAt.toISOString(),
      closedAt: iso(row.closedAt),
      taken:
        row.takenBy && row.takenAt
          ? {
              by: {
                id: row.takenBy,
                name: users.get(row.takenBy)?.name ?? null,
              },
              at: row.takenAt.toISOString(),
            }
          : null,
      messages: said
        .filter(({ alertId }) => alertId === row.id)
        .map((message) => ({
          id: String(message.id),
          kind: message.kind,
          times: message.times,
          text: message.text,
          createdAt: message.createdAt.toISOString(),
          sentAt: iso(message.sentAt),
          lastError: message.lastError,
        })),
      version: row.version,
      actions: alertGate({
        alert: row,
        permissions: viewer.permissions,
        actorId: viewer.id,
      }),
    }
  })
}

const isNow = (row: AlertRow) => severityOf(row) === 'now'

/** One page of the past alerts, or every open one. */
export async function listAlerts(
  db: Executor,
  input: {
    view?: AlertListView
    cursor?: string
    limit?: number
    viewer: AlertViewer
    auth: AuthAdapter
  }
): Promise<{ alerts: AlertBody[]; nextCursor: string | null }> {
  const { view = 'open', limit = PAGE_SIZE, viewer, auth } = input
  if (view === 'open') {
    const rows = await db
      .select()
      .from(alerts)
      .where(isNull(alerts.closedAt))
      .orderBy(asc(alerts.openedAt), asc(alerts.id))
    // A stable sort: the oldest first among the ones of one severity
    rows.sort((a, b) => Number(isNow(b)) - Number(isNow(a)))
    return { alerts: await bodiesOf(db, rows, viewer, auth), nextCursor: null }
  }

  const cursor =
    input.cursor === undefined ? undefined : decodeCursor(input.cursor, PAST)
  if (cursor === null) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [
        {
          path: 'cursor',
          message:
            'Not a cursor of this list. Start again from the first page.',
        },
      ],
    })
  }
  const rows = await db
    .select()
    .from(alerts)
    .where(
      and(
        isNotNull(alerts.closedAt),
        cursor &&
          sql`(${alerts.closedAt}, ${alerts.id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
      )
    )
    .orderBy(...newestFirst(alerts.closedAt, alerts.id))
    .limit(limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    alerts: await bodiesOf(db, page, viewer, auth),
    nextCursor:
      rows.length > limit && last?.closedAt
        ? encodeCursor({ at: last.closedAt, id: last.id }, PAST)
        : null,
  }
}

/** What is watched and how it stands, read now. */
export async function alertWatchView(
  db: Executor,
  now: Date
): Promise<AlertWatchBody & { isLookDue: boolean }> {
  const { alertTimings, heartbeatUrl } = getRouteRuntime()
  const [watch] = await db
    .select({
      ...getTableColumns(alertWatch),
      isLookDue: sql<boolean>`${isLookDue(now, alertTimings)}`,
    })
    .from(alertWatch)
  // One that only waits for the next run is no news
  const [unsent] = await db
    .select()
    .from(alertMessages)
    .where(
      and(
        isNull(alertMessages.sentAt),
        or(isNotNull(alertMessages.lastError), hasWaitedForLong(now))
      )
    )
    .orderBy(asc(alertMessages.id))
    .limit(1)
  const open = await db.select().from(alerts).where(isNull(alerts.closedAt))
  return {
    checkedAt: iso(watch?.checkedAt ?? null),
    channel: {
      adapter: alertsProvider.selected(),
      waitingSince: iso(unsent?.createdAt ?? null),
      lastError: unsent?.lastError ?? null,
    },
    outside: {
      isSet: heartbeatUrl !== undefined,
      calledAt: iso(watch?.heartbeatAt ?? null),
    },
    watched: watch
      ? watchedLines(
          await readPlatform(db, { watch, now }),
          open.map(problemOf),
          alertTimings,
          now
        )
      : [],
    isLookDue: watch?.isLookDue ?? true,
  }
}

/**
 * A person says that they are on it, in the route's transaction. It is
 * the only thing anyone can do to an alert, and it ends nothing.
 */
export async function takeAlert(
  tx: Tx,
  input: {
    alertId: string
    expectedVersion: number
    viewer: AlertViewer
    auth: AuthAdapter
    requestId: string
    now: Date
  }
): Promise<AlertBody> {
  const { alertId, now, viewer } = input
  // Every look needs this row, so a request that stands still lets go of it
  await limitTx(tx)
  const [row] = await tx
    .select()
    .from(alerts)
    .where(eq(alerts.id, alertId))
    .for('update')
  if (!row) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no alert with this id.',
    })
  }
  assertFresh(row.version, input.expectedVersion)
  // Their roles once more, now that it is this alert's turn
  const { permissions } = await accessOf(tx, viewer.id)
  const answer = alertGate({ alert: row, permissions, actorId: viewer.id }).take
  if (!answer.allowed) {
    throw answer.reason === 'ALERT_TAKE_NOT_PERMITTED'
      ? new ApiProblem({
          status: 403,
          code: API_ERROR_CODES.forbidden,
          detail: 'Your role does not allow this.',
        })
      : new ApiProblem({
          status: 409,
          code: answer.reason,
          detail: answer.message,
        })
  }

  const [taken] = await tx
    .update(alerts)
    .set({
      takenBy: viewer.id,
      takenAt: now,
      remindAt: nextReminderAt(
        { severity: severityOf(row), openedAt: row.openedAt, takenAt: now },
        getRouteRuntime().alertTimings,
        now
      ),
    })
    .where(eq(alerts.id, row.id))
    .returning()
  await writeAudit(tx, {
    actor: { type: 'operator', id: viewer.id },
    trigger: 'api',
    action: 'alerts.alert.taken',
    entity: { type: 'alert', id: row.id },
    severity: 'low',
    requestId: input.requestId,
    before: { takenBy: row.takenBy },
    after: { takenBy: viewer.id, check: row.check, subject: row.subject },
  })
  const [body] = await bodiesOf(
    tx,
    [taken],
    { ...viewer, permissions },
    input.auth
  )
  return body
}
