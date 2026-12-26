import 'server-only'

import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  lte,
  not,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import { ALERT_CHECKS } from '~domain/alerts/checks'
import { severityOf } from '~domain/alerts/words'
import { backoffCeilingMs } from '~domain/outbox/backoff'
import { withTx, type Db, type Executor } from '~server/db/client'
import { alertMessages, alerts } from '~server/db/schema'
import { alertsProvider } from '~server/providers/alerts'
import { classifyProviderError } from '~server/providers/errors'
import { deadlineAfter, type Deadline } from '~server/work/budget'

import { hasCome, limitTx } from './limits'

/** It never gives up, so the waits stay short enough to matter. */
const RETRY = { baseMs: 30_000, factor: 2, capMs: 15 * 60_000 }

/** After this long an unsent message means that nobody can be told. */
const CANNOT_TELL_AFTER_MS = 15 * 60_000

type Outcome = 'nothing_due' | 'sent' | 'failed'

const isDue = (now: Date) =>
  and(
    isNull(alertMessages.sentAt),
    hasCome(alertMessages.nextAttemptAt, now, RETRY.capMs)
  )

/**
 * Sends the messages that are due, the urgent ones first and then the
 * oldest, until one fails: the next one would go the same way. At least one,
 * and then more for as long as there is time. The rest go with the next run.
 *
 * A message can go out twice: when the channel took it and its answer came
 * too late, or when the app dies before it has noted the answer. It cannot
 * get lost.
 */
export async function sendMessages(
  db: Db,
  now: Date,
  deadline: Deadline = deadlineAfter(Infinity)
): Promise<number> {
  // Most runs have none, and need one read to know it
  if ((await db.$count(alertMessages, isDue(now))) === 0) return 0
  let sent = 0
  while (sent === 0 || !deadline.expired()) {
    const outcome = await sendNext(db, now)
    if (outcome !== 'sent') break
    sent += 1
  }
  return sent
}

const earlier = alias(alertMessages, 'earlier')
const urgent = ALERT_CHECKS.filter((check) => severityOf({ check }) === 'now')

function sendNext(db: Db, now: Date): Promise<Outcome> {
  return withTx(db, async (tx) => {
    await limitTx(tx)
    const [due] = await tx
      .select({ message: alertMessages, check: alerts.check })
      .from(alertMessages)
      .innerJoin(alerts, eq(alerts.id, alertMessages.alertId))
      .where(
        and(
          isDue(now),
          // "It is over" never comes before "it began"
          not(
            exists(
              tx
                .select({ one: sql`1` })
                .from(earlier)
                .where(
                  and(
                    eq(earlier.alertId, alertMessages.alertId),
                    isNull(earlier.sentAt),
                    lt(earlier.id, alertMessages.id)
                  )
                )
            )
          )
        )
      )
      .orderBy(desc(inArray(alerts.check, urgent)), asc(alertMessages.id))
      .limit(1)
      .for('update', { of: alertMessages, skipLocked: true })
    if (!due) return 'nothing_due'

    const { message, check } = due
    const change = (values: Partial<typeof alertMessages.$inferInsert>) =>
      tx
        .update(alertMessages)
        .set({ attempts, ...values })
        .where(eq(alertMessages.id, message.id))
    const attempts = message.attempts + 1
    try {
      await alertsProvider.get().send({
        id: String(message.id),
        alertId: message.alertId,
        kind: message.kind,
        severity: severityOf({ check }),
        text: message.text,
      })
    } catch (error) {
      const { code, message: why } = classifyProviderError(error)
      console.error(
        JSON.stringify({ event: 'alerts.message.failed', code, why, attempts })
      )
      await change({
        lastError: code,
        nextAttemptAt: new Date(+now + backoffCeilingMs(attempts, RETRY)),
      })
      return 'failed'
    }
    await change({ sentAt: now, lastError: null })
    return 'sent'
  })
}

/** Whether a message is so old that it should have got out by now. */
export const hasWaitedForLong = (now: Date) =>
  lte(alertMessages.createdAt, new Date(+now - CANNOT_TELL_AFTER_MS))

/**
 * Whether a message gets out at all. False once one has waited for a
 * while: then somebody has to hear it another way (outside.ts).
 */
export async function canTell(db: Executor, now: Date): Promise<boolean> {
  const late = await db.$count(
    alertMessages,
    and(isNull(alertMessages.sentAt), hasWaitedForLong(now))
  )
  return late === 0
}
