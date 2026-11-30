'use client'

import { useQuery } from '@tanstack/react-query'
import { ChevronRight, LineChart } from 'lucide-react'
import Link from 'next/link'

import {
  AmountDisplay,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ContentState,
  CurrencyBadge,
  Skeleton,
} from '@acme/ui'
import { errorMessage } from '~lib/api/errors'

import { instrumentsQueryOptions } from './queries'

/**
 * The instruments the product trades, with the price of the moment.
 * Each one leads to its page, where it can be bought and sold.
 */
export function InstrumentList() {
  const instruments = useQuery(instrumentsQueryOptions)
  const rows = instruments.data?.instruments ?? []

  return (
    <Card padding="none" className="overflow-hidden">
      <CardHeader className="p-6 pb-4">
        <CardTitle as="h2">Shares</CardTitle>
        <CardDescription>
          Prices refresh every few seconds. They are simulated for the demo, and
          so are the companies.
        </CardDescription>
      </CardHeader>
      <ContentState
        status={
          instruments.isPending
            ? 'loading'
            : instruments.isError
              ? 'error'
              : rows.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="9rem"
        loadingLabel="Loading the prices"
        loading={
          <div className="flex flex-col gap-3 px-6 pb-6">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-12 w-full" />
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
          icon: <LineChart />,
          title: 'Nothing to trade',
          description: 'There are no instruments yet.',
        }}
      >
        <ul className="flex flex-col pb-2">
          {rows.map((instrument) => (
            <li key={instrument.symbol} className="border-t border-border">
              <Link
                href={`/app/trade/${instrument.symbol}`}
                className="flex items-center gap-4 px-6 py-3 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
              >
                <CurrencyBadge
                  code={instrument.symbol}
                  kind="equity"
                  size="sm"
                />
                <span className="min-w-0 flex-1 truncate text-body-sm text-fg-muted">
                  {instrument.name}
                </span>
                <AmountDisplay
                  value={instrument.quote.price}
                  symbol="$"
                  minDecimals={2}
                  maxDecimals={instrument.priceScale}
                  className="font-medium text-fg"
                />
                <ChevronRight aria-hidden className="size-4 text-fg-subtle" />
              </Link>
            </li>
          ))}
        </ul>
      </ContentState>
    </Card>
  )
}
