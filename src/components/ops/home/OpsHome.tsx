'use client'

import { useQuery } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ContentState,
  Skeleton,
  Typography,
} from '@acme/ui'
import { formatTime } from '~components/ops/holds/holds-query'
import { TEXT_LINK } from '~components/ops/text-link'
import { durationInWords } from '~domain/shared/time-words'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { opsOverviewQueryOptions, type OpsOverview } from './overview-query'

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`

/** How long ago a time was, in words: "3 hours". */
export const ageOf = (iso: string, now: Date): string =>
  durationInWords(now.getTime() - new Date(iso).getTime())

/** One card of the home: a count, what it is, and where to go. */
interface CountCard {
  id: string
  title: string
  count: number
  /** What the count is, for one and for many. */
  one: string
  many: string
  /** A sentence under the count, such as how long the oldest waited. */
  detail?: string
  href: string
  linkLabel: string
}

/** The cards this overview has, in the order of the nav. */
function cardsOf(overview: OpsOverview, now: Date): CountCard[] {
  const cards: CountCard[] = []
  const oldest = (at: string | null, verb: string) =>
    at ? `The oldest has ${verb} ${ageOf(at, now)}.` : undefined

  // First: it says whether the rest can be waited for
  if (overview.alerts) {
    cards.push({
      id: 'alerts',
      title: 'Alerts',
      count: overview.alerts.open,
      one: 'problem of the platform is open',
      many: 'problems of the platform are open',
      detail: oldest(overview.alerts.oldestAt, 'been open for'),
      href: '/ops/alerts',
      linkLabel: 'Open alerts',
    })
  }
  if (overview.identityReviews) {
    cards.push({
      id: 'identity-reviews',
      title: 'Identity reviews',
      count: overview.identityReviews.waiting,
      one: 'application waits for a reviewer',
      many: 'applications wait for a reviewer',
      detail: oldest(overview.identityReviews.oldestAt, 'waited'),
      href: '/ops/kyc',
      linkLabel: 'Open identity reviews',
    })
  }
  if (overview.businessReviews) {
    cards.push({
      id: 'business-reviews',
      title: 'Business reviews',
      count: overview.businessReviews.waiting,
      one: 'business waits for a reviewer',
      many: 'businesses wait for a reviewer',
      detail: oldest(overview.businessReviews.oldestAt, 'waited'),
      href: '/ops/kyb',
      linkLabel: 'Open business reviews',
    })
  }
  if (overview.holds) {
    cards.push({
      id: 'holds',
      title: 'Holds',
      count: overview.holds.open,
      one: 'hold waits for a decision',
      many: 'holds wait for a decision',
      detail: oldest(overview.holds.oldestAt, 'waited'),
      href: '/ops/holds',
      linkLabel: 'Open holds',
    })
  }
  if (overview.travelRuleReviews) {
    cards.push({
      id: 'travel-rule',
      title: 'Travel Rule reviews',
      count: overview.travelRuleReviews.waiting,
      one: 'send waits for a reviewer',
      many: 'sends wait for a reviewer',
      detail: oldest(overview.travelRuleReviews.oldestAt, 'waited'),
      href: '/ops/travel-rule',
      linkLabel: 'Open Travel Rule',
    })
  }
  if (overview.approvals) {
    cards.push({
      id: 'approvals',
      title: 'Approvals',
      count: overview.approvals.waiting,
      one: 'request waits for a second person',
      many: 'requests wait for a second person',
      detail: oldest(overview.approvals.oldestAt, 'waited'),
      href: '/ops/approvals',
      linkLabel: 'Open approvals',
    })
  }
  if (overview.transfers) {
    const { parked, otherStuck: others, oldestParkedAt } = overview.transfers
    cards.push({
      id: 'transfers',
      title: 'Parked transfers',
      count: parked,
      one: 'transfer is parked',
      many: 'transfers are parked',
      detail:
        [
          oldest(oldestParkedAt, 'been parked for'),
          others > 0 &&
            `${plural(others, 'more needs', 'more need')} a person, behind a dead event or an answer that cannot be read.`,
        ]
          .filter(Boolean)
          .join(' ') || undefined,
      href: others > 0 ? '/ops/transfers?view=stuck' : '/ops/transfers',
      linkLabel: 'Open transfers',
    })
  }
  if (overview.reconciliation) {
    const { openBreaks, oldestAt, importProblem } = overview.reconciliation
    cards.push({
      id: 'reconciliation',
      title: 'Differences with the bank',
      count: openBreaks,
      one: 'reconciliation break is open',
      many: 'reconciliation breaks are open',
      detail:
        [
          importProblem === 'refused' &&
            'The import of bank statements has stopped.',
          importProblem === 'no_statement' &&
            'No bank statement has come for more than 36 hours.',
          oldest(oldestAt, 'been open for'),
        ]
          .filter(Boolean)
          .join(' ') || undefined,
      // A stopped import is told above the days
      href: importProblem
        ? '/ops/reconciliation'
        : '/ops/reconciliation?view=breaks',
      linkLabel: 'Open reconciliation',
    })
  }
  if (overview.ledger) {
    cards.push({
      id: 'ledger',
      title: 'Differences in the ledger',
      count: overview.ledger.stuck,
      one: 'journal has not been the same in TigerBeetle and Postgres for ten minutes or more',
      many: 'journals have not been the same in TigerBeetle and Postgres for ten minutes or more',
      href: '/ops/ledger',
      linkLabel: 'Open the ledger',
    })
  }
  if (overview.outbox) {
    cards.push({
      id: 'outbox',
      title: 'Dead events',
      count: overview.outbox.dead,
      one: 'event used its last attempt',
      many: 'events used their last attempt',
      detail:
        overview.outbox.dead > 0
          ? 'Each holds back the later events of its record until it is requeued.'
          : undefined,
      href: '/ops/outbox',
      linkLabel: 'Open the outbox',
    })
  }
  if (overview.orders) {
    cards.push({
      id: 'orders',
      title: 'Stuck orders',
      count: overview.orders.stuck,
      one: 'order needs a person',
      many: 'orders need a person',
      href: '/ops/orders',
      linkLabel: 'Open orders',
    })
  }
  if (overview.conversions) {
    cards.push({
      id: 'conversions',
      title: 'Stuck conversions',
      count: overview.conversions.stuck,
      one: 'conversion needs a person',
      many: 'conversions need a person',
      href: '/ops/conversions',
      linkLabel: 'Open conversions',
    })
  }
  return cards
}

function CountTile({ card }: { card: CountCard }) {
  const headingId = `home-${card.id}`
  return (
    <Card role="region" aria-labelledby={headingId} className="h-full">
      <CardHeader>
        <CardTitle as="h2" id={headingId}>
          {card.title}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <p className="flex flex-col gap-1">
          <span
            className={
              card.count > 0
                ? 'text-h2 text-fg tabular-nums'
                : 'text-h2 text-fg-muted tabular-nums'
            }
          >
            {card.count}
          </span>
          <span className="text-body-sm text-fg">
            {card.count === 1 ? card.one : card.many}
          </span>
        </p>
        {card.detail && (
          <p className="text-body-sm text-fg-muted">{card.detail}</p>
        )}
        <Link
          href={card.href}
          className="mt-auto inline-flex items-center gap-1 self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {card.linkLabel}
          <ArrowRight aria-hidden className="size-4" />
        </Link>
      </CardContent>
    </Card>
  )
}

/**
 * Whether the emergency stop is on, as a plain status. The warning is
 * the layout's banner, on every page of the console, so the home does
 * not say it a second time.
 */
function EmergencyStop({
  stop,
  link,
}: {
  stop: OpsOverview['emergencyStop']
  link: ReactNode
}) {
  if (!stop.on) {
    return (
      <p className="text-body-sm text-fg-muted">
        The emergency stop is off. Background work runs as usual.
      </p>
    )
  }
  return (
    <p className="text-body-sm text-fg">
      The emergency stop is on
      {stop.changedAt ? ` since ${formatTime(stop.changedAt)}` : ''}. Background
      work waits until it is off, and nothing is lost.
      {link && <> {link}</>}
    </p>
  )
}

/**
 * The home of the ops console: one card per area the person's roles
 * read, with how much waits for a person there, how long the oldest
 * has waited where that helps, and a link to its queue. Above them,
 * whether the emergency stop is on, as a status: the layout's banner is
 * the warning. The counts are the ones each area
 * keeps, so a card never disagrees with the list it links to.
 */
export function OpsHome({ now }: { now?: () => Date } = {}) {
  const overview = useQuery(opsOverviewQueryOptions())
  const at = now?.() ?? new Date()
  const cards = overview.data ? cardsOf(overview.data, at) : []

  return (
    <ContentState
      status={
        overview.isPending
          ? 'loading'
          : showsLoadError(overview)
            ? 'error'
            : 'ready'
      }
      minHeight="16rem"
      loadingLabel="Loading what waits for a person"
      loading={
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-40 w-full" />
          ))}
        </div>
      }
      error={{
        title: 'The counts did not load',
        description: errorMessage(overview.error, 'Try again in a moment.'),
        onRetry: () => void overview.refetch(),
      }}
    >
      {overview.data && (
        <div className="flex flex-col gap-6">
          {overview.isError && (
            <Typography variant="body-sm" tone="muted">
              The counts could not be loaded again. They are shown as they were
              when they last loaded.
            </Typography>
          )}
          <EmergencyStop
            stop={overview.data.emergencyStop}
            link={
              overview.data.outbox ? (
                <Link href="/ops/outbox" className={TEXT_LINK}>
                  Open the outbox
                </Link>
              ) : null
            }
          />
          {cards.length > 0 ? (
            <ul
              aria-label="What waits for a person"
              className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
            >
              {cards.map((card) => (
                <li key={card.id} className="min-w-0">
                  <CountTile card={card} />
                </li>
              ))}
            </ul>
          ) : (
            <Typography tone="muted">
              Your role reads none of the queues. The links on the side are the
              screens you can open.
            </Typography>
          )}
        </div>
      )}
    </ContentState>
  )
}
