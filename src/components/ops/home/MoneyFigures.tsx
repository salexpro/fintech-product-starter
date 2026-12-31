import { AmountDisplay, cn } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'

import { BarOnALine } from './BarOnALine'
import { changeOf } from './money'
import type { OpsMoney } from './overview-query'

const usd = { symbol: '$', minDecimals: 2 } as const

interface Figure {
  id: string
  label: string
  now: string
  /** What it was at the same time yesterday. */
  before: string
  href: string
}

/** How many there are: each counts by its size, whichever way it goes. */
const differencesOf = (breaks: number) =>
  breaks === 0
    ? 'Differences with the bank'
    : `${breaks} ${breaks === 1 ? 'difference' : 'differences'} with the bank`

/** The figures this person reads, two of today and two of now. */
function figuresOf({ settled, held, difference }: OpsMoney): Figure[] {
  return [
    ...(settled
      ? [
          {
            id: 'in',
            label: 'Money in today',
            now: settled.today.in,
            before: settled.yesterday.in,
            href: '/ops/transfers?view=all&kind=deposit',
          },
          {
            id: 'out',
            label: 'Money out today',
            now: settled.today.out,
            before: settled.yesterday.out,
            href: '/ops/transfers?view=all&kind=withdrawal',
          },
        ]
      : []),
    ...(held
      ? [
          {
            id: 'held',
            label: 'Held for a person',
            now: held.now,
            before: held.yesterday,
            href: '/ops/holds',
          },
        ]
      : []),
    ...(difference
      ? [
          {
            id: 'difference',
            label: differencesOf(difference.breaks),
            now: difference.now,
            before: difference.yesterday,
            href: '/ops/reconciliation?view=breaks',
          },
        ]
      : []),
  ]
}

/**
 * What it is more or less than yesterday. Without a colour: more money in
 * is not good news by itself, and neither is less of it bad.
 */
function Change({ now, before }: Pick<Figure, 'now' | 'before'>) {
  const change = changeOf(now, before)
  return change === '0.00' ? (
    'Same as yesterday'
  ) : (
    <>
      <AmountDisplay value={change} {...usd} sign="always" /> vs yesterday
    </>
  )
}

const CELL = 'relative flex flex-col gap-1 bg-surface p-4'
/** The gaps of the grid are its lines. */
const GRID =
  'grid h-full grid-cols-2 gap-px overflow-hidden rounded-card border border-border bg-border shadow-card'

const LABEL = 'text-caption sm:text-body-sm'
const AMOUNT = 'text-h3 sm:text-h2'
const CHANGE = 'text-caption'

/** Four figures of money, each next to the same time yesterday. */
export function MoneyFigures({ money }: { money: OpsMoney }) {
  return (
    <dl className={GRID}>
      {figuresOf(money).map(({ id, label, now, before, href }) => (
        <div
          key={id}
          className={cn(
            CELL,
            'transition-colors duration-(--duration-fast) ease-standard hover:bg-canvas'
          )}
        >
          <dt className={cn(LABEL, 'text-fg-muted')}>
            {/* All of the cell follows it */}
            <Link
              href={href}
              className="rounded-control outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {label}
            </Link>
          </dt>
          <dd className="mt-auto">
            <AmountDisplay
              value={now}
              {...usd}
              className={cn(AMOUNT, 'tabular-nums')}
            />
          </dd>
          <dd className={cn(CHANGE, 'text-fg-subtle tabular-nums')}>
            <Change now={now} before={before} />
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** The same four places, while the figures load. */
export function MoneyFiguresPlaceholder() {
  return (
    <div className={GRID}>
      {[0, 1, 2, 3].map((index) => (
        <div key={index} className={CELL}>
          <BarOnALine line={LABEL} className="h-3 w-24" />
          <BarOnALine line={AMOUNT} className="h-6 w-28" />
          <BarOnALine line={CHANGE} className="h-3 w-20" />
        </div>
      ))}
    </div>
  )
}
