import type { WaitingQueue } from '~domain/alerts/checks'
import {
  inOrderOfAttention,
  urgencyOfQueue,
  type Urgency,
} from '~domain/ops/attention'

import type { OpsOverview } from './overview-query'

/** One line of the list "Needs attention": a queue that is not empty, or an alert. */
export interface AttentionItem {
  id: string
  name: string
  /** Why it is there, in one short sentence. */
  why: string
  /** How many wait. Null for an alert, which does not say. */
  count: number | null
  /** Since when the oldest of them has, or null when nothing says. */
  since: Date | null
  urgency: Urgency
  href: string
}

type Line = Omit<AttentionItem, 'since' | 'urgency'> & {
  oldestAt: string | null | undefined
  /** Whose limit it goes by, or how urgent it is whatever its age. */
  by: WaitingQueue | { always: Urgency }
}

const IMPORT_WORDS = {
  refused: 'The last one did not pass its checks, and the next ones wait.',
  no_statement: 'None has come for more than 36 hours.',
} as const

/**
 * Everything on the overview that needs a person, the most urgent first and
 * then the oldest (inOrderOfAttention). A queue with nothing in it is not
 * here, and neither is one the person's roles do not read.
 */
export function attentionItems(
  overview: OpsOverview,
  now: Date
): AttentionItem[] {
  const { transfers, reconciliation, alerts, emergencyStop } = overview
  const lines: Line[] = []

  for (const alert of alerts?.platform ?? []) {
    // The banner of every page says it, louder and at once
    if (alert.check === 'work_stopped' && emergencyStop.on) continue
    lines.push({
      id: `alert-${alert.id}`,
      name: alert.title,
      why: 'An alert is open.',
      count: null,
      oldestAt: alert.openedAt,
      by: { always: alert.severity === 'now' ? 'now' : 'urgent' },
      href: '/ops/alerts',
    })
  }
  if (overview.ledger) {
    lines.push({
      id: 'ledger',
      name: 'Differences in the ledger',
      why: 'TigerBeetle and Postgres do not have the same journals.',
      count: overview.ledger.stuck,
      oldestAt: null,
      by: { always: 'now' },
      href: '/ops/ledger',
    })
  }
  if (transfers) {
    // Parked ones have a queue of their own. With others that are stuck the
    // list that has both is the one to open
    const { parked, otherStuck } = transfers
    lines.push({
      id: 'transfers',
      name: otherStuck > 0 ? 'Stuck transfers' : 'Parked transfers',
      why: 'Background work could not finish them.',
      count: parked + otherStuck,
      // Only a parked one says since when. With others the line has no age
      // and is urgent, as the alert about them is told at once
      oldestAt: otherStuck > 0 ? null : transfers.oldestParkedAt,
      by: 'transfers',
      href: otherStuck > 0 ? '/ops/transfers?view=stuck' : '/ops/transfers',
    })
  }
  if (overview.orders) {
    lines.push({
      id: 'orders',
      name: 'Stuck orders',
      why: 'They are past their time and still open at the broker.',
      count: overview.orders.stuck,
      oldestAt: overview.orders.oldestAt,
      by: 'orders',
      href: '/ops/orders',
    })
  }
  if (overview.conversions) {
    lines.push({
      id: 'conversions',
      name: 'Stuck conversions',
      why: 'They are past their time and still open at the issuer.',
      count: overview.conversions.stuck,
      oldestAt: overview.conversions.oldestAt,
      by: 'conversions',
      href: '/ops/conversions',
    })
  }
  if (overview.outbox) {
    lines.push({
      id: 'outbox',
      name: 'Dead events',
      why: 'Background work gave up on them. Each holds back its record.',
      count: overview.outbox.dead,
      oldestAt: overview.outbox.oldestAt,
      by: { always: 'urgent' },
      href: '/ops/outbox',
    })
  }
  // The alert about the statements says since when, once there is one
  const importProblem =
    reconciliation?.importProblem &&
    !alerts?.platform.some((alert) => alert.check === 'statements_late')
      ? reconciliation.importProblem
      : null
  if (importProblem) {
    lines.push({
      id: 'statements',
      name: 'Bank statements do not come in',
      why: IMPORT_WORDS[importProblem],
      count: null,
      oldestAt: null,
      by: { always: 'urgent' },
      href: '/ops/reconciliation',
    })
  }
  if (reconciliation) {
    lines.push({
      id: 'reconciliation',
      name: 'Differences with the bank',
      why: 'A statement and the ledger do not agree.',
      count: reconciliation.openBreaks,
      oldestAt: reconciliation.oldestAt,
      by: 'breaks',
      href: '/ops/reconciliation?view=breaks',
    })
  }
  if (overview.holds) {
    lines.push({
      id: 'holds',
      name: 'Holds',
      why: 'A check stopped these payments. Release or reject them.',
      count: overview.holds.open,
      oldestAt: overview.holds.oldestAt,
      by: 'holds',
      href: '/ops/holds',
    })
  }
  if (overview.travelRuleReviews) {
    lines.push({
      id: 'travel-rule',
      name: 'Travel Rule reviews',
      why: 'Who receives these sends has to be looked at.',
      count: overview.travelRuleReviews.waiting,
      oldestAt: overview.travelRuleReviews.oldestAt,
      by: 'travel_rule',
      href: '/ops/travel-rule',
    })
  }
  if (overview.approvals) {
    lines.push({
      id: 'approvals',
      name: 'Approvals',
      why: 'A colleague asked for a second person.',
      count: overview.approvals.waiting,
      oldestAt: overview.approvals.oldestAt,
      by: 'approvals',
      href: '/ops/approvals',
    })
  }
  // No money waits in the two reviews, so nothing says when one is urgent
  if (overview.identityReviews) {
    lines.push({
      id: 'identity-reviews',
      name: 'Identity reviews',
      why: 'The provider could not decide about these people.',
      count: overview.identityReviews.waiting,
      oldestAt: overview.identityReviews.oldestAt,
      by: { always: 'waiting' },
      href: '/ops/kyc',
    })
  }
  if (overview.businessReviews) {
    lines.push({
      id: 'business-reviews',
      name: 'Business reviews',
      why: 'A person looks at every business before it can move money.',
      count: overview.businessReviews.waiting,
      oldestAt: overview.businessReviews.oldestAt,
      by: { always: 'waiting' },
      href: '/ops/kyb',
    })
  }

  return inOrderOfAttention(
    lines
      .filter(({ count }) => count !== 0)
      .map(({ oldestAt, by, ...line }) => {
        const since = oldestAt ? new Date(oldestAt) : null
        return {
          ...line,
          since,
          urgency:
            typeof by === 'string' ? urgencyOfQueue(by, since, now) : by.always,
        }
      })
  )
}
