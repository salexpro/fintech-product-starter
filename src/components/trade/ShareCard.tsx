'use client'

import { useQuery } from '@tanstack/react-query'
import { ArrowDownRight, ArrowUpRight } from 'lucide-react'
import { useState } from 'react'

import {
  AmountDisplay,
  Card,
  ContentState,
  LineChart,
  SegmentedControl,
  Skeleton,
} from '@acme/ui'
import { CHART_RANGE_WORDS, type ChartRange } from '~domain/market/history'
import { INSTRUMENTS, type InstrumentSymbol } from '~domain/money/assets'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import {
  axisDollars,
  dollars,
  RANGE_OPTIONS,
  readingTime,
  timeLabels,
} from '~lib/chart-words'

import { changeOf, PriceChange, TONE_OF } from './PriceChange'
import { priceHistoryQueryOptions, quoteQueryOptions } from './queries'
import { chartPoints, FIRST_RANGE, SHARE_RANGES } from './share-chart'

const ARROW_OF = {
  up: <ArrowUpRight aria-hidden className="size-4" />,
  down: <ArrowDownRight aria-hidden className="size-4" />,
  level: null,
}

/**
 * What one share costs, how far that is from where the chart begins, and
 * the chart. The price is asked for again each time it can have changed,
 * and the line ends at it.
 */
export function ShareCard({
  symbol,
  isSimulated = false,
}: {
  symbol: InstrumentSymbol
  /** Whether the prices are made here, also at night and on a Sunday. */
  isSimulated?: boolean
}) {
  const [range, setRange] = useState<ChartRange>(FIRST_RANGE)
  const quote = useQuery(quoteQueryOptions(symbol))
  const history = useQuery(priceHistoryQueryOptions(symbol, range))
  const points = chartPoints(history.data, quote.data)
  const price = quote.data?.price ?? points.at(-1)?.value
  // The range on the line, which is the one before while another loads
  const shown = history.data?.range ?? range
  const change = price && points.length > 0 && changeOf(points[0].value, price)

  return (
    <Card
      padding="none"
      className="grid gap-x-6 p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:p-6"
    >
      <div className="flex flex-col gap-1">
        {price ? (
          <AmountDisplay
            value={price}
            symbol="$"
            maxDecimals={2}
            size="xl"
            className="text-fg"
            data-testid="quote-price"
          />
        ) : showsLoadError(quote) ? (
          <p className="text-h3 text-fg">No price right now</p>
        ) : (
          <Skeleton className="my-1 h-9 w-40" />
        )}
        <p className="flex h-5 items-center gap-1 text-body-sm">
          {change && (
            <>
              <span className={ARROW_INK[change.direction]}>
                {ARROW_OF[change.direction]}
              </span>
              <PriceChange change={change} />{' '}
              <span className="ml-0.5 text-fg-muted">
                {CHART_RANGE_WORDS[shown]}
              </span>
            </>
          )}
        </p>
      </div>
      <SegmentedControl
        aria-label="How far back the chart goes"
        className="self-start max-sm:order-last max-sm:mt-4"
        value={range}
        onValueChange={setRange}
        options={SHARE_RANGES.map((value) => RANGE_OPTIONS[value])}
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
        minHeight="17.5rem"
        loadingLabel="Loading the chart"
        loading={<Skeleton className="mt-7 h-60 w-full" />}
        error={{
          title: 'The chart did not load',
          description: errorMessage(history.error, 'Try again in a moment.'),
          onRetry: () => void history.refetch(),
        }}
      >
        <LineChart
          points={points}
          label={`Price of ${INSTRUMENTS[symbol].name}, ${CHART_RANGE_WORDS[shown]}`}
          tone={change ? TONE_OF[change.direction] : 'brand'}
          formatValue={dollars}
          formatTime={readingTime}
          formatTick={axisDollars}
          timeTicks={timeLabels}
          loading={history.isPlaceholderData}
          plotClassName="h-64"
        />
      </ContentState>
      {isSimulated && points.length > 0 && (
        <p className="mt-4 text-caption text-fg-muted max-sm:order-last sm:col-span-2 sm:border-t sm:border-border sm:pt-4">
          This market is simulated and never closes.
        </p>
      )}
    </Card>
  )
}

const ARROW_INK = {
  up: 'text-positive',
  down: 'text-negative',
  level: 'text-fg-muted',
}
