import { BarChart, Card, formatAmount, Skeleton, Typography } from '@acme/ui'

import { BarOnALine } from './BarOnALine'
import { barsOf, dollarTick, totalsOf } from './money'
import type { OpsMoney } from './overview-query'

const write = (amount: string) =>
  `$${formatAmount(amount, { minDecimals: 2 })?.digits ?? amount}`

const TITLE = 'Money in and out'
const CARD = 'h-full gap-1 px-4 pt-4 pb-3 sm:px-5'

/** What came in and went out on each of the last days, today at the end. */
export function MoneyChart({
  settled,
}: {
  settled: NonNullable<OpsMoney['settled']>
}) {
  const totals = totalsOf(settled.days)
  const period = `Last ${settled.days.length / 7} weeks`
  return (
    <Card padding="none" className={CARD}>
      <Typography variant="label" as="h2">
        {TITLE}
      </Typography>
      <BarChart
        bars={barsOf(settled.days, write)}
        names={{ up: 'In', down: 'Out' }}
        label={`${TITLE} on each of the last ${settled.days.length} days, in UTC`}
        barName="Day"
        summary={{
          label: period,
          up: write(totals.in),
          down: write(totals.out),
        }}
        formatTick={dollarTick}
      />
    </Card>
  )
}

/** As high as the chart, with its line of sums, which can break in two. */
export function MoneyChartPlaceholder() {
  return (
    <Card padding="none" className={CARD}>
      <Typography variant="label" as="h2">
        {TITLE}
      </Typography>
      <div className="mb-3 flex flex-wrap justify-between gap-x-4 gap-y-1">
        <BarOnALine line="text-body-sm" className="h-3 w-20" />
        <BarOnALine line="text-body-sm" className="h-3 w-60" />
      </div>
      <Skeleton className="h-36 w-full" />
    </Card>
  )
}
