'use client'

import { useQuery } from '@tanstack/react-query'
import { LineChart as LineChartIcon } from 'lucide-react'

import {
  AmountDisplay,
  AssetMark,
  Card,
  cn,
  ContentState,
  Skeleton,
  Sparkline,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { isZero } from '~components/balances/display'
import { usePortfolio } from '~components/balances/use-portfolio'
import { SHARE_SCALE } from '~domain/money/assets'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { changeOf, PriceChange, TONE_OF } from './PriceChange'
import { instrumentsQueryOptions, priceHistoryQueryOptions } from './queries'
import { chartPoints, FIRST_RANGE } from './share-chart'
import type { ApiInstrument } from './types'

/**
 * One share: its name, the shape of its day, its price and how far that
 * is from a day ago. The row and the page behind it work the change out
 * from the same history, so the two never differ.
 */
function InstrumentRow({ instrument }: { instrument: ApiInstrument }) {
  const { symbol, name, quote } = instrument
  const history = useQuery(priceHistoryQueryOptions(symbol, FIRST_RANGE))
  const portfolio = usePortfolio()
  const points = chartPoints(history.data, quote)
  const change =
    points.length > 0 ? changeOf(points[0].value, quote.price) : null
  const held = portfolio.data?.positions.find(
    ({ asset }) => asset.code === symbol
  )?.quantity

  return (
    <li>
      <Link
        href={`/app/trade/${symbol}`}
        className="grid min-h-18 grid-cols-[minmax(0,1fr)_3.5rem_4rem] items-center gap-3 border-t border-border px-4 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:grid-cols-[minmax(0,1fr)_10rem_9rem] sm:gap-8 sm:px-6"
      >
        <span className="flex min-w-0 items-center gap-3">
          <AssetMark code={symbol} kind="equity" className="max-sm:hidden" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-label text-fg">{name}</span>
            <span className="truncate text-caption text-fg-muted">
              {held && !isZero(held) ? (
                <>
                  You hold{' '}
                  <AmountDisplay
                    value={held}
                    currency={symbol}
                    minDecimals={0}
                    maxDecimals={SHARE_SCALE}
                  />
                </>
              ) : (
                symbol
              )}
            </span>
          </span>
        </span>
        {points.length > 0 ? (
          <Sparkline
            points={points}
            tone={change ? TONE_OF[change.direction] : 'brand'}
            className="h-9 w-full"
          />
        ) : (
          // The price stands without its line where that did not load
          <Skeleton
            className={cn('h-9 w-full', history.isError && 'invisible')}
          />
        )}
        <span className="flex flex-col items-end">
          <AmountDisplay
            value={quote.price}
            symbol="$"
            maxDecimals={2}
            className="text-label text-fg"
          />
          {change && (
            <PriceChange
              change={change}
              only="percent"
              className="text-caption"
            />
          )}
        </span>
      </Link>
    </li>
  )
}

/**
 * The instruments the product trades, with the price of the moment and
 * the line of the last day. Each one leads to its page.
 */
export function InstrumentList() {
  const instruments = useQuery(instrumentsQueryOptions)
  const rows = instruments.data?.instruments ?? []

  return (
    <Card padding="none" className="overflow-hidden">
      <ContentState
        status={
          instruments.isPending
            ? 'loading'
            : showsLoadError(instruments)
              ? 'error'
              : rows.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="13.5rem"
        loadingLabel="Loading the prices"
        loading={
          <div className="flex flex-col gap-4 p-6">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        }
        error={{
          title: 'The prices did not load',
          description: errorMessage(
            instruments.error,
            'Try again in a moment.'
          ),
          onRetry: () => void instruments.refetch(),
        }}
        empty={{
          icon: <LineChartIcon />,
          title: 'Nothing to trade',
          description: 'There are no shares yet.',
        }}
      >
        <ul className="-mt-px">
          {rows.map((instrument) => (
            <InstrumentRow key={instrument.symbol} instrument={instrument} />
          ))}
        </ul>
      </ContentState>
    </Card>
  )
}
