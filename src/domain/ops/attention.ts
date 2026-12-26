import type { AlertCheck, WaitingQueue } from '../alerts/checks'
import { ALERT_TIMINGS } from '../alerts/timings'

/**
 * What comes first in the list on the home of the ops console. It goes by
 * the rules the alerts go by, so the home never calls something urgent that
 * nobody would be told about, nor the other way round.
 */
export const URGENCIES = [
  /** The platform has stopped doing something. It reaches more people the longer it lasts. */
  'now',
  /** It has waited for longer than it may, or background work gave up on it. */
  'urgent',
  /** It is within its time. */
  'waiting',
] as const
export type Urgency = (typeof URGENCIES)[number]

/**
 * Whether the home shows what an alert is about already, with a count: a
 * queue that waits for a person, the steps that gave up, and the journals
 * the two databases of the ledger differ on. The home names only the other
 * alerts, so that it says each thing once.
 */
export const isCountedOnHome = (alert: {
  check: AlertCheck
  subject: string
}): boolean =>
  alert.check === 'money_waiting' ||
  alert.check === 'work_failed' ||
  (alert.check === 'ledger_off' && alert.subject === 'stores_differ')

/**
 * Whether a queue with something in it has waited for too long, as the alert
 * about it decides (waitingMoney in ../alerts/rules). One with no time to go
 * by has: that alert is told at once.
 *
 * Only what the person may see goes in. From "urgent" next to a young age
 * they could tell that an older one is there, and that it is their own.
 */
export function urgencyOfQueue(
  queue: WaitingQueue,
  oldestAt: Date | null,
  now: Date
): Urgency {
  const limitMs = ALERT_TIMINGS.waitingMs[queue]
  // No limit: counted only once its own flow has waited for long
  if (limitMs === 0 || oldestAt === null) return 'urgent'
  return +now - +oldestAt >= limitMs ? 'urgent' : 'waiting'
}

/**
 * The most urgent first, then the one that has waited longest. One that
 * does not say since when comes before the ones that do. A stable sort,
 * so what is equal stays in the order it was given.
 */
export function inOrderOfAttention<
  Item extends { urgency: Urgency; since: Date | null },
>(items: readonly Item[]): Item[] {
  const rank = ({ urgency }: Item) => URGENCIES.indexOf(urgency)
  return [...items].sort(
    (a, b) => rank(a) - rank(b) || +(a.since ?? 0) - +(b.since ?? 0)
  )
}
