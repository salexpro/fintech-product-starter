'use client'

import { useQuery } from '@tanstack/react-query'

import { Card, cn, ContentState, Typography } from '@acme/ui'
import { formatTime } from '~components/ops/format'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { attentionItems } from './attention'
import { AttentionList, AttentionPlaceholder } from './AttentionList'
import { MoneyChart, MoneyChartPlaceholder } from './MoneyChart'
import { MoneyFigures, MoneyFiguresPlaceholder } from './MoneyFigures'
import { opsMoneyQueryOptions, opsOverviewQueryOptions } from './overview-query'

type Query = {
  isPending: boolean
  isError: boolean
  data: unknown
  error: unknown
  refetch: () => unknown
}

const errorOf = (query: Query, what: string) => ({
  title: `The ${what} did not load`,
  description: errorMessage(query.error, 'Try again in a moment.'),
  onRetry: () => void query.refetch(),
})

/** Said when a load failed and an earlier one is still on screen. */
function NotNew({ query, what }: { query: Query; what: string }) {
  return query.isError ? (
    <Typography variant="body-sm" tone="muted" className={WIDE}>
      The {what} could not be loaded again. They are shown as they were when
      they last loaded.
    </Typography>
  ) : null
}

const WIDE = 'lg:col-span-2'
// On a phone the list comes before the chart: it says what to do
const AFTER_THE_LIST = 'order-last lg:order-none'

/** How far today has come, and what it stands next to. */
export function TodaySoFar() {
  const { data, dataUpdatedAt } = useQuery(opsMoneyQueryOptions())
  // A role that reads no figure has nothing to say it of
  if (data && Object.keys(data).length === 0) return null
  // Without a time yet the sentence keeps its place, out of sight and out of
  // what a screen reader gets
  return (
    <p className={cn('text-body-sm text-fg-muted', !data && 'invisible')}>
      Today until {data ? utcTime.format(dataUpdatedAt) : '00:00'} UTC, next to
      the same time yesterday
    </p>
  )
}

const utcTime = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

/** The four figures, and the last weeks as bars. */
function Money() {
  const query = useQuery(opsMoneyQueryOptions())
  const money = query.data
  if (query.isPending) {
    return (
      <>
        <div aria-busy="true">
          <span className="sr-only">Loading the figures</span>
          <MoneyFiguresPlaceholder />
        </div>
        <div aria-hidden className={AFTER_THE_LIST}>
          <MoneyChartPlaceholder />
        </div>
      </>
    )
  }
  if (!money || showsLoadError(query)) {
    return (
      <Card padding="none" className={WIDE}>
        <ContentState
          status="error"
          minHeight="14rem"
          error={errorOf(query, 'figures')}
        />
      </Card>
    )
  }
  return (
    <>
      <NotNew query={query} what="figures" />
      {Object.keys(money).length > 0 && <MoneyFigures money={money} />}
      {money.settled && (
        <div className={AFTER_THE_LIST}>
          <MoneyChart settled={money.settled} />
        </div>
      )}
    </>
  )
}

/** The list of what needs a person. */
function Attention({ now }: { now?: () => Date }) {
  const query = useQuery(opsOverviewQueryOptions())
  const at = now?.() ?? new Date()
  const overview = query.data
  if (query.isPending) {
    return (
      <div aria-busy="true" className={WIDE}>
        <span className="sr-only">Loading what needs attention</span>
        <AttentionPlaceholder />
      </div>
    )
  }
  if (!overview || showsLoadError(query)) {
    return (
      <Card padding="none" className={WIDE}>
        <ContentState
          status="error"
          minHeight="14rem"
          error={errorOf(query, 'list')}
        />
      </Card>
    )
  }
  return (
    <>
      <NotNew query={query} what="counts" />
      {/* Who reads the outbox has the banner of the layout instead */}
      {overview.emergencyStop.on && !overview.outbox && (
        <Typography variant="body-sm" className={WIDE}>
          The emergency stop is on
          {overview.emergencyStop.changedAt &&
            ` since ${formatTime(overview.emergencyStop.changedAt)}`}
          . Background work waits until it is off, and nothing is lost.
        </Typography>
      )}
      <div className={WIDE}>
        <AttentionList items={attentionItems(overview, at)} now={at} />
      </div>
    </>
  )
}

/**
 * The home of the ops console, where a shift starts: how money moves today
 * next to yesterday, and then what needs a person, the most urgent first.
 *
 * Both come with the page. After that the two parts ask by themselves, so
 * the list does not wait for the sums.
 * Nothing about the person who looks is in either (src/server/ops).
 */
export function OpsHome({ now }: { now?: () => Date } = {}) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Money />
      <Attention now={now} />
    </div>
  )
}
