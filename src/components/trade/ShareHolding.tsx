'use client'

import { AmountDisplay, Card, CardTitle, cn } from '@acme/ui'
import { FailedCard } from '~components/app/FailedCard'
import { isZero } from '~components/balances/display'
import { shareOf } from '~components/balances/sums'
import { usePortfolio } from '~components/balances/use-portfolio'
import { SHARE_SCALE, type InstrumentSymbol } from '~domain/money/assets'
import { showsLoadError } from '~lib/api/polling'

import { gainOnCost, PriceChange } from './PriceChange'

/**
 * What the customer holds of one share, and what it has cost them. Nothing
 * for one they do not hold: the order form beside it is where that begins.
 */
export function ShareHolding({ symbol }: { symbol: InstrumentSymbol }) {
  const portfolio = usePortfolio()
  if (showsLoadError(portfolio)) {
    return <FailedCard title="You hold" query={portfolio} />
  }
  const position = portfolio.data?.positions.find(
    ({ asset }) => asset.code === symbol
  )
  if (!position || isZero(position.quantity)) return null
  const { quantity, locked, value, averagePrice } = position
  const total = portfolio.data?.total
  const gain = gainOnCost(position)
  const shares = (amount: string) => (
    <AmountDisplay value={amount} minDecimals={0} maxDecimals={SHARE_SCALE} />
  )
  const figures = [
    { label: 'Shares', value: shares(quantity) },
    {
      label: 'Average price',
      value: averagePrice && (
        <AmountDisplay value={averagePrice} symbol="$" maxDecimals={2} />
      ),
    },
    {
      label: 'Worth',
      value: value && <AmountDisplay value={value} symbol="$" />,
    },
    {
      label: 'Gain',
      value: gain && <PriceChange change={gain} className="font-semibold" />,
      isWide: true,
    },
    {
      label: 'Of your total',
      value: value && total && !isZero(total) && `${shareOf(value, total)}%`,
    },
    { label: 'Set aside', value: !isZero(locked) && shares(locked) },
  ].filter((figure) => figure.value)

  return (
    <Card padding="none" className="gap-4 p-5 sm:p-6">
      <CardTitle as="h2">You hold</CardTitle>
      <dl className="grid grid-cols-3 items-end gap-4 sm:gap-x-6">
        {figures.map((figure) => (
          <div
            key={figure.label}
            className={cn(
              'flex flex-col gap-0.5',
              figure.isWide && 'col-span-2'
            )}
          >
            <dt className="text-caption text-fg-muted">{figure.label}</dt>
            <dd className="text-body font-semibold text-fg tabular-nums sm:text-h4">
              {figure.value}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}
