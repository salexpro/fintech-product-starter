'use client'

import { useQuery } from '@tanstack/react-query'

import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ContentState,
  Skeleton,
} from '@acme/ui'
import { INSTRUMENTS, type InstrumentSymbol } from '~domain/money/assets'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { Price } from './Price'
import { quoteQueryOptions } from './queries'

const timeOf = (iso: string) =>
  new Intl.DateTimeFormat('en-US', { timeStyle: 'medium' }).format(
    new Date(iso)
  )

/**
 * The price of one instrument, asked for again each time it can have
 * changed. The figure is the one the server sent, never one worked out
 * here.
 */
export function QuoteCard({ symbol }: { symbol: InstrumentSymbol }) {
  const quote = useQuery(quoteQueryOptions(symbol))

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{INSTRUMENTS[symbol].name}</CardTitle>
        <CardDescription>
          The price of one share. Prices here are simulated for the demo.
        </CardDescription>
      </CardHeader>
      <ContentState
        status={
          quote.isPending
            ? 'loading'
            : showsLoadError(quote)
              ? 'error'
              : 'ready'
        }
        minHeight="4.5rem"
        loadingLabel="Loading the price"
        loading={<Skeleton className="h-10 w-40" />}
        error={{
          title: 'The price did not load',
          description: errorMessage(quote.error, 'Try again in a moment.'),
          onRetry: () => void quote.refetch(),
        }}
      >
        {quote.data && (
          <div className="flex flex-col gap-1">
            <Price
              size="lg"
              value={quote.data.price}
              className="font-semibold text-fg"
              data-testid="quote-price"
            />
            <p className="text-caption text-fg-subtle">
              As of {timeOf(quote.data.asOf)}
            </p>
          </div>
        )}
      </ContentState>
    </Card>
  )
}
