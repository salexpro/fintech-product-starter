'use client'

import { useState } from 'react'

import {
  AmountDisplay,
  Card,
  cn,
  ContentState,
  LineChart,
  SegmentedControl,
  Skeleton,
} from '@acme/ui'
import { When } from '~components/app/When'
import { CHART_RANGE_WORDS } from '~domain/market/history'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import {
  axisDollars,
  dollars,
  RANGE_OPTIONS,
  readingTime,
  timeLabels,
} from '~lib/chart-words'

import { MoneyFigure } from './MoneyFigure'
import type { ApiPortfolioHistory } from './portfolio-queries'
import { changeOf, gainOf, negative } from './sums'
import {
  FIRST_RANGE,
  pointsOf,
  TOTAL_RANGES,
  type TotalRange,
} from './total-chart'
import { usePortfolio, usePortfolioHistory } from './use-portfolio'

/**
 * Why the line is where it is: what came in, what went out, and what the
 * prices did. The three are the whole change of the total. For an account
 * younger than the range, also when it begins.
 */
function WhatMoved({
  history,
  total,
}: {
  history: ApiPortfolioHistory
  /** The total the chart ends at. */
  total: string
}) {
  const figures = [
    { label: 'Money in', value: history.moneyIn },
    { label: 'Money out', value: negative(history.moneyOut) },
    { label: 'From prices', value: gainOf(history, total), isGain: true },
  ]
  return (
    <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-3 text-caption text-fg-muted max-sm:order-last sm:col-span-2 sm:border-t sm:border-border sm:pt-4">
      <dl className="grid grid-cols-3 gap-4 max-sm:w-full sm:flex sm:gap-6">
        {figures.map(({ label, value, isGain }) => (
          <div
            key={label}
            className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-2"
          >
            <dt>{label}</dt>
            <dd>
              <AmountDisplay
                value={value}
                symbol="$"
                sign="always"
                colored={isGain}
                className={cn('font-medium', !isGain && 'text-fg')}
              />
            </dd>
          </div>
        ))}
      </dl>
      {history.since && (
        <p>
          Since <When at={history.since} withTime />
        </p>
      )}
    </div>
  )
}

/**
 * What the customer has in all: the first thing the home page says. Before
 * the first money there is no line to draw and nothing to compare with, so
 * it says only that.
 */
export function TotalCard({ className }: { className?: string }) {
  const [range, setRange] = useState<TotalRange>(FIRST_RANGE)
  const portfolio = usePortfolio()
  const history = usePortfolioHistory(range, portfolio.data)
  const total = portfolio.data?.total
  // A line that is behind ends where it was read, and not at the total
  const points = history.data
    ? pointsOf(history.data, history.isBehind ? undefined : portfolio.data)
    : []
  const isNew = history.data !== undefined && points.length === 0
  // The range of the line, which is the one before while another loads
  const shown = history.data?.range ?? range

  return (
    // On a phone the choice of a range is under the chart, for the thumb
    <Card
      padding="none"
      className={cn(
        'grid gap-x-6 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:p-6',
        className
      )}
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-body-sm text-fg-muted">Total</h2>
        {total ? (
          <MoneyFigure value={total} className="text-display text-fg" />
        ) : total === null || showsLoadError(portfolio) ? (
          // As tall as the figure, so nothing moves when it comes back
          <p className="flex h-11 items-center text-h3 text-fg sm:h-14">
            Not known right now
          </p>
        ) : (
          <Skeleton className="my-1 h-9 w-56 sm:h-12" />
        )}
        <p className="min-h-5 text-body-sm text-fg-muted">
          {isNew
            ? 'Your total and how it changes show here once money has come in.'
            : total &&
              history.data && (
                <>
                  <AmountDisplay
                    value={changeOf(history.data, total)}
                    symbol="$"
                    sign="always"
                    className="font-medium text-fg"
                  />{' '}
                  {CHART_RANGE_WORDS[shown]}
                </>
              )}
        </p>
      </div>
      {!isNew && (
        <>
          <SegmentedControl
            aria-label="How far back the chart goes"
            className="self-start max-sm:order-last max-sm:mt-4"
            value={range}
            onValueChange={setRange}
            options={TOTAL_RANGES.map((value) => ({
              ...RANGE_OPTIONS[value],
              value,
            }))}
          />
          <ContentState
            className="sm:col-span-2"
            status={
              history.isPending
                ? 'loading'
                : showsLoadError(history)
                  ? 'error'
                  : 'ready'
            }
            minHeight="14.5rem"
            loadingLabel="Loading the chart"
            loading={<Skeleton className="h-52 w-full" />}
            error={{
              title: 'The chart did not load',
              description: errorMessage(
                history.error,
                'Try again in a moment.'
              ),
              onRetry: () => void history.refetch(),
            }}
          >
            <LineChart
              points={points}
              label={`Your total, ${CHART_RANGE_WORDS[shown]}`}
              formatValue={dollars}
              formatTime={readingTime}
              formatTick={axisDollars}
              timeTicks={timeLabels}
              loading={history.isPlaceholderData}
              plotClassName="h-52"
            />
          </ContentState>
          {history.data && (
            <WhatMoved
              history={history.data}
              // The one above the chart, so the figures add up to its change.
              // Not while money has just come in that the history does not have
              total={
                (!history.isBehind && total) || points[points.length - 1].value
              }
            />
          )}
        </>
      )}
    </Card>
  )
}
