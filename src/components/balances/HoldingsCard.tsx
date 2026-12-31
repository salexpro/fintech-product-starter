'use client'

import { WalletMinimal } from 'lucide-react'

import {
  AmountDisplay,
  AssetMark,
  Card,
  CardTitle,
  cn,
  ContentState,
  Skeleton,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import {
  changeOf,
  gainOnCost,
  PriceChange,
} from '~components/trade/PriceChange'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { displayOf, isZero } from './display'
import type { ApiPosition } from './portfolio-queries'
import { usePortfolio } from './use-portfolio'

const NOT_FREE = [
  ['locked', 'set aside'],
  ['due', 'on its way'],
  // Not in the value beside it: the bank has not sent it yet
  ['pending', 'more on its way'],
] as const

/** Where a person goes to do something with an asset. */
function hrefOf({ asset }: ApiPosition): string {
  if (asset.kind === 'equity') return `/app/trade/${asset.code}`
  return asset.kind === 'stablecoin' ? '/app/convert' : '/app/transfers'
}

/** What of it is not free to use, a line for each. */
function NotFree({ position }: { position: ApiPosition }) {
  const display = displayOf(position.asset)
  return NOT_FREE.filter(([figure]) => !isZero(position[figure])).map(
    ([figure, words]) => (
      <span key={figure}>
        <AmountDisplay value={position[figure]} {...display} /> {words}
      </span>
    )
  )
}

/**
 * On a wide screen a row has three columns. On a phone there are two: the
 * price joins the quantity, and what is not free stands under them, so the
 * value has its side to itself, with the gain of a share, and nothing is
 * cut.
 */
function HoldingRow({ position }: { position: ApiPosition }) {
  const { asset, quantity, price, priceDayAgo, value } = position
  const display = displayOf(asset)
  const gain = gainOnCost(position)
  return (
    <tr className="relative border-t border-border hover:bg-surface-hover">
      {/* Takes the room the figures leave, and is cut before they are */}
      <th
        scope="row"
        className="h-15 w-full max-w-0 py-2 pr-3 pl-4 text-left font-normal sm:pl-6"
      >
        <span className="flex items-center gap-3">
          <AssetMark
            code={asset.code}
            kind={asset.kind}
            symbol={display.symbol}
          />
          <span className="flex min-w-0 flex-col">
            <Link
              href={hrefOf(position)}
              className="truncate text-label text-fg outline-none after:absolute after:inset-0 focus-visible:after:rounded-control focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {asset.name}
            </Link>
            <span className="truncate text-caption text-fg-muted">
              {asset.kind === 'fiat' ? (
                asset.code
              ) : (
                <AmountDisplay
                  value={quantity}
                  {...display}
                  currency={asset.code}
                />
              )}
              {price && (
                <span className="sm:hidden">
                  {' · '}
                  <AmountDisplay value={price} symbol="$" maxDecimals={2} />
                </span>
              )}
            </span>
            <span className="flex flex-col text-caption text-fg-muted sm:hidden">
              <NotFree position={position} />
            </span>
          </span>
        </span>
      </th>
      <td className="px-3 text-right whitespace-nowrap max-sm:hidden">
        {price && (
          <span className="flex flex-col items-end">
            <AmountDisplay
              value={price}
              symbol="$"
              maxDecimals={2}
              className="text-body-sm text-fg"
            />
            {priceDayAgo && (
              <PriceChange
                change={changeOf(priceDayAgo, price)}
                only="percent"
                className="text-caption"
              />
            )}
          </span>
        )}
      </td>
      <td className="pr-4 pl-3 text-right whitespace-nowrap sm:pr-6">
        <span className="flex flex-col items-end">
          {value === null ? (
            <span className="text-body-sm text-fg-muted">No price now</span>
          ) : (
            <AmountDisplay
              value={value}
              symbol="$"
              className="text-label text-fg"
            />
          )}
          {gain && (
            <span className="text-caption">
              <span className="sr-only">Gain </span>
              <PriceChange change={gain} className="max-[24rem]:hidden" />
              <PriceChange
                change={gain}
                only="amount"
                className="min-[24rem]:hidden"
              />
            </span>
          )}
          <span className="flex flex-col items-end text-caption text-fg-muted max-sm:hidden">
            <NotFree position={position} />
          </span>
        </span>
      </td>
    </tr>
  )
}

/** Dollars always, and every other asset there is something of. */
const isShown = (position: ApiPosition) =>
  position.asset.kind === 'fiat' ||
  !isZero(position.quantity) ||
  !isZero(position.pending)

/**
 * What the total is made of, one row for each asset. The values add up to
 * the total to the cent: the server rounds each of them before it adds.
 */
export function HoldingsCard({ className }: { className?: string }) {
  const portfolio = usePortfolio()
  const rows = portfolio.data?.positions.filter(isShown) ?? []
  return (
    <Card padding="none" className={cn('overflow-hidden', className)}>
      <CardTitle as="h2" className="px-4 py-4 sm:px-6">
        What you hold
      </CardTitle>
      <ContentState
        status={
          portfolio.isPending
            ? 'loading'
            : showsLoadError(portfolio)
              ? 'error'
              : rows.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="12rem"
        loadingLabel="Loading what you hold"
        loading={
          <div className="flex flex-col gap-3 px-4 pb-6 sm:px-6">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-12 w-full" />
            ))}
          </div>
        }
        error={{
          title: 'What you hold did not load',
          description: errorMessage(
            portfolio.error,
            'Nothing was changed. Try again in a moment.'
          ),
          onRetry: () => void portfolio.refetch(),
        }}
        empty={{
          icon: <WalletMinimal />,
          title: 'Nothing yet',
          description:
            'Dollars, ACUSD and shares show here once you have some.',
        }}
      >
        <table className="w-full border-collapse">
          <caption className="sr-only">What you hold, by asset</caption>
          <thead className="sr-only">
            <tr>
              <th scope="col">Asset</th>
              <th scope="col" className="max-sm:hidden">
                Price
              </th>
              <th scope="col">Value</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((position) => (
              <HoldingRow key={position.asset.code} position={position} />
            ))}
          </tbody>
        </table>
      </ContentState>
    </Card>
  )
}
