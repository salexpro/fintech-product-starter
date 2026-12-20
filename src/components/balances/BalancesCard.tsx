'use client'

import { useQuery } from '@tanstack/react-query'
import { Wallet } from 'lucide-react'
import { useRef } from 'react'

import {
  AmountDisplay,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  cn,
  ContentState,
  CurrencyBadge,
  Skeleton,
} from '@acme/ui'
import { ASSETS, isAssetCode } from '~domain/money/assets'
import { errorMessage } from '~lib/api/errors'
import { pollInterval, stopOnClientError } from '~lib/api/polling'
import type { ApiAsset, ApiBalance } from '~lib/api/types'

import { balancesQueryOptions, hasMoneyMoving } from './balances-query'

const heading =
  'px-4 py-2.5 text-caption font-medium whitespace-nowrap text-fg-muted'
const cell = 'px-4 py-3 align-top sm:align-middle'
// The card's own inset, for the first column and for the last one shown
const first = 'pl-6 text-left'
const last = 'pr-6 text-right'
// Pending and Locked have columns of their own from the `sm` width up.
// On a phone they sit under Available instead, so nothing is cut off,
// and Available is then the last column.
const wideOnly = 'hidden sm:table-cell'

/** How an asset is written: its symbol and how many decimals to show. */
function displayOf(asset: ApiAsset) {
  // The server names the asset and its scale. How to show it is the
  // interface's own knowledge, and an asset it has not heard of yet
  // still shows, with every decimal.
  if (!isAssetCode(asset.code)) {
    return { symbol: undefined, minDecimals: 0, maxDecimals: asset.scale }
  }
  const known = ASSETS[asset.code]
  return {
    symbol: 'symbol' in known ? known.symbol : undefined,
    ...known.display,
  }
}

const isZero = (amount: string) => /^0(\.0+)?$/.test(amount)

const FIGURE_LABELS = { pending: 'Pending', locked: 'Locked' } as const

function Amount({
  asset,
  value,
  strong = false,
}: {
  asset: ApiAsset
  value: string
  strong?: boolean
}) {
  return (
    <AmountDisplay
      value={value}
      {...displayOf(asset)}
      className={cn(
        strong ? 'font-medium text-fg' : 'text-fg-muted',
        // An empty column recedes, so the amounts that matter stand out
        !strong && isZero(value) && 'text-fg-subtle'
      )}
    />
  )
}

function BalanceRow({ balance }: { balance: ApiBalance }) {
  const { asset } = balance
  return (
    <tr className="border-t border-border">
      <th scope="row" className={cn(cell, first, 'font-normal')}>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <CurrencyBadge
            code={asset.code}
            kind={asset.kind}
            symbol={displayOf(asset).symbol}
            size="sm"
          />
          <span className="text-fg-muted">{asset.name}</span>
        </span>
      </th>
      <td className={cn(cell, last, 'sm:pr-4')}>
        <Amount asset={asset} value={balance.available} strong />
        <dl
          data-compact
          className="mt-1 flex flex-col items-end gap-0.5 text-caption sm:hidden"
        >
          {(['pending', 'locked'] as const).map((figure) => (
            <div key={figure} className="flex gap-2">
              <dt className="text-fg-subtle">{FIGURE_LABELS[figure]}</dt>
              <dd>
                <Amount asset={asset} value={balance[figure]} />
              </dd>
            </div>
          ))}
        </dl>
      </td>
      <td className={cn(cell, wideOnly, 'text-right')}>
        <Amount asset={asset} value={balance.pending} />
      </td>
      <td className={cn(cell, wideOnly, last)}>
        <Amount asset={asset} value={balance.locked} />
      </td>
    </tr>
  )
}

/**
 * What the customer holds, by asset, read from the ledger through the
 * typed client. Every number on it is one the server sent: there is no
 * total worked out in the browser and nothing shown before it is true.
 * While money is on its way it asks the server again by itself.
 */
export function BalancesCard() {
  // What was moving at the last look, and since when it has looked that
  // way: the pace of asking again starts over each time it changes
  const moving = useRef<{ what: string; since: number } | null>(null)
  const balances = useQuery({
    ...balancesQueryOptions,
    // A deposit that settles or a withdrawal that leaves changes these
    // numbers in the background. While something is on its way or set
    // aside, the card asks again by itself, at the pace every other
    // waiting screen uses, and stops once every balance is at rest.
    refetchInterval: (query) => {
      const rows = query.state.data?.balances
      if (
        !rows ||
        !hasMoneyMoving(rows) ||
        stopOnClientError(query.state.error)
      ) {
        moving.current = null
        return false
      }
      // An order that rests for a day keeps its amount set aside. New
      // money on its way beside it is a change, and is followed closely.
      const what = rows
        .map(
          ({ asset, pending, locked }) => `${asset.code}:${pending}:${locked}`
        )
        .join()
      if (moving.current?.what !== what) {
        moving.current = { what, since: Date.now() }
      }
      return pollInterval({
        isFinal: false,
        lastChangedAt: moving.current.since,
        now: Date.now(),
      })
    },
  })
  const rows = balances.data?.balances ?? []

  return (
    <Card padding="none" className="overflow-hidden">
      <CardHeader className="p-6 pb-4">
        <CardTitle as="h2">Balances</CardTitle>
        <CardDescription>
          What you hold, by asset. Pending is on its way to you and cannot be
          spent yet. Locked is set aside for a request of yours that is in
          progress.
        </CardDescription>
      </CardHeader>
      <ContentState
        status={
          balances.isPending
            ? 'loading'
            : balances.isError
              ? 'error'
              : rows.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="9rem"
        loadingLabel="Loading your balances"
        loading={
          <div className="flex flex-col gap-3 px-6 pb-6">
            {Array.from({ length: 2 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        }
        error={{
          title: 'Your balances did not load',
          description: errorMessage(
            balances.error,
            'Nothing was changed. Try again in a moment.'
          ),
          onRetry: () => void balances.refetch(),
        }}
        empty={{
          icon: <Wallet />,
          title: 'No balances yet',
          description:
            'What you hold shows here once money has come in. Nothing has so far.',
        }}
      >
        {/* Should a long amount still not fit, the table scrolls inside
            the card and does not widen the page */}
        <div className="relative overflow-x-auto pb-2">
          <table className="w-full border-collapse text-body-sm">
            <caption className="sr-only">Your balances by asset</caption>
            <thead>
              <tr>
                <th scope="col" className={cn(heading, first)}>
                  Asset
                </th>
                <th scope="col" className={cn(heading, last, 'sm:pr-4')}>
                  Available
                </th>
                <th scope="col" className={cn(heading, wideOnly, 'text-right')}>
                  {FIGURE_LABELS.pending}
                </th>
                <th scope="col" className={cn(heading, wideOnly, last)}>
                  {FIGURE_LABELS.locked}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((balance) => (
                <BalanceRow key={balance.asset.code} balance={balance} />
              ))}
            </tbody>
          </table>
        </div>
      </ContentState>
    </Card>
  )
}
