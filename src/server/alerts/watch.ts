import 'server-only'

import { and, eq, isNull, not, type SQL } from 'drizzle-orm'

import type { Problem } from '~domain/alerts/checks'
import { stepsFor, type AlertStep } from '~domain/alerts/lifecycle'
import { problemsIn } from '~domain/alerts/rules'
import type { AlertTimings } from '~domain/alerts/timings'
import { messageText, type AlertMessageKind } from '~domain/alerts/words'
import { canonicalJson } from '~domain/idempotency/hash'
import { siteConfig } from '~lib/site'
import { withTx, type Db, type Tx } from '~server/db/client'
import { alertMessages, alerts, alertWatch } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'

import { hasCome, limitTx } from './limits'
import { readPlatform } from './reading'

export type AlertRow = typeof alerts.$inferSelect

/** An alert's problem as the rules and the words take it. */
export const problemOf = (row: AlertRow): Problem =>
  ({
    check: row.check,
    subject: row.subject,
    since: row.since,
    facts: row.facts,
  }) as Problem

/** The page a message links to. */
const alertsPage = () => new URL('/ops/alerts', siteConfig.url).href

/** Whether it is time to look. */
export const isLookDue = (now: Date, timings: AlertTimings): SQL =>
  hasCome(alertWatch.nextCheckAt, now, timings.everyMs)

export interface LookResult {
  opened: number
  closed: number
}
const NOTHING: LookResult = { opened: 0, closed: 0 }

/**
 * Looks at the platform once, and writes what became of each alert with
 * the messages that say so, in one transaction.
 *
 * It holds the one row of `alert_watch` meanwhile, so of the runs that
 * overlap one looks and the others go on without waiting. That lock is
 * also what makes one alert of one problem.
 */
export async function look(db: Db, now: Date): Promise<LookResult> {
  const timings = getRouteRuntime().alertTimings
  // Most runs come between two looks, and need one read to know it
  const tooSoon = await db.$count(alertWatch, not(isLookDue(now, timings)))
  if (tooSoon > 0) return NOTHING
  return withTx(db, async (tx) => {
    await limitTx(tx)
    await tx
      .insert(alertWatch)
      .values({ watchingSince: now, nextCheckAt: now })
      .onConflictDoNothing()
    const [watch] = await tx
      .select()
      .from(alertWatch)
      .where(isLookDue(now, timings))
      .for('update', { skipLocked: true })
    // Another run is looking, or has looked meanwhile
    if (!watch) return NOTHING

    const reading = await readPlatform(tx, { watch, now })
    const open = await tx
      .select()
      .from(alerts)
      .where(isNull(alerts.closedAt))
      .orderBy(alerts.openedAt, alerts.id)
      .for('update')
    const problems = problemsIn(reading, open.map(problemOf), timings, now)
    const steps = stepsFor(open, problems, timings, now)
    for (const step of steps) await write(tx, step, open, now)

    await tx.update(alertWatch).set({
      checkedAt: now,
      nextCheckAt: new Date(+now + timings.everyMs),
    })
    const count = (what: AlertStep['do']) =>
      steps.filter((step) => step.do === what).length
    return { opened: count('open'), closed: count('close') }
  })
}

/** Writes one step, and the message it is told with. */
async function write(
  tx: Tx,
  step: AlertStep,
  open: readonly AlertRow[],
  now: Date
): Promise<void> {
  if (step.do === 'open') {
    const { check, subject, since, facts, size } = step.problem
    const [row] = await tx
      .insert(alerts)
      .values({
        check,
        subject,
        since,
        facts,
        openedAt: now,
        remindAt: step.remindAt,
        toldSize: size,
      })
      .returning()
    await say(tx, { kind: 'opened', row, now })
    return
  }
  const row = open.find(({ id }) => id === step.id)!
  const change = (values: Partial<typeof alerts.$inferInsert>) =>
    tx.update(alerts).set(values).where(eq(alerts.id, row.id))

  switch (step.do) {
    case 'doubt':
      // Whatever comes back is new
      await change({ clearSince: now, toldSize: row.toldSize && 0 })
      return
    case 'close':
      // Never before it was opened, which a run with a wrong clock can have
      // put in the future
      await change({ closedAt: row.openedAt > now ? row.openedAt : now })
      await say(tx, { kind: 'closed', row, now })
      return
    case 'keep': {
      const { hasGrown, problem, remind, remindAt, toldSize } = step
      const { since, facts, size } = problem
      const next = { since, facts, clearSince: null, remindAt, toldSize }
      const isSaid =
        remind &&
        (await say(tx, {
          kind: 'reminder',
          row: { ...row, ...next },
          now,
          hasGrown,
        }))
      // An update moves the version on, and with it what a person who is
      // looking at the alert may do. So none when there is nothing new
      const isNews =
        remind ||
        row.clearSince !== null ||
        toldSize !== row.toldSize ||
        +(since ?? 0) !== +(row.since ?? 0) ||
        canonicalJson(facts) !== canonicalJson(row.facts)
      if (isNews) await change({ ...next, ...(isSaid && { toldSize: size }) })
    }
  }
}

/**
 * Writes a message for the sender (send.ts), and says whether it did. A
 * reminder is left out while one of the same alert has not got out: when the
 * channel is back, one message is worth more than five.
 */
async function say(
  tx: Tx,
  input: {
    kind: AlertMessageKind
    row: AlertRow
    now: Date
    hasGrown?: boolean
  }
): Promise<boolean> {
  const { hasGrown, kind, now, row } = input
  if (kind === 'reminder') {
    const unsent = await tx.$count(
      alertMessages,
      and(eq(alertMessages.alertId, row.id), isNull(alertMessages.sentAt))
    )
    if (unsent > 0) return false
  }
  await tx.insert(alertMessages).values({
    alertId: row.id,
    kind,
    text: messageText({
      kind,
      problem: problemOf(row),
      openedAt: row.openedAt,
      isTaken: row.takenAt !== null,
      hasGrown,
      now,
      link: alertsPage(),
    }),
    createdAt: now,
    nextAttemptAt: now,
  })
  return true
}
