'use client'

import { AmountDisplay, DataTable, type DataTableColumn } from '@acme/ui'
import { isZero } from '~components/balances/display'
import { MoneyFigure } from '~components/balances/MoneyFigure'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { MUTED, Section } from '~components/ops/record/parts'

import type { OpsCustomer } from './customers-query'

type Money = NonNullable<OpsCustomer['money']>
type Position = Money['positions'][number]

/** What of an asset is theirs and not free to use, as their own page says it. */
const NOT_FREE = [
  ['locked', 'set aside'],
  ['due', 'on its way'],
] as const

/**
 * Dollars, tokens and shares do not add up, so their decimal marks need not
 * stand under each other.
 */
const COLUMNS: DataTableColumn<Position>[] = [
  {
    id: 'asset',
    header: 'Asset',
    grow: true,
    cell: ({ asset }) => asset.name,
  },
  {
    id: 'available',
    header: 'Available',
    numeric: true,
    // What is not free stands under it, on lines of its own
    nowrap: false,
    cell: (position) => {
      const display = amountDisplayOf(position.asset.code)
      return (
        <span className="flex flex-col items-end whitespace-nowrap">
          <AmountDisplay value={position.available} {...display} />
          {NOT_FREE.filter(([figure]) => !isZero(position[figure])).map(
            ([figure, words]) => (
              <span key={figure} className="text-fg-muted">
                <AmountDisplay value={position[figure]} {...display} /> {words}
              </span>
            )
          )}
        </span>
      )
    },
  },
  {
    id: 'worth',
    header: 'Worth',
    numeric: true,
    width: '8rem',
    onSmall: 'aside',
    cell: ({ value }) =>
      value === null ? (
        <span className="text-fg-muted">No price now</span>
      ) : (
        <AmountDisplay value={value} {...amountDisplayOf('USD')} />
      ),
  },
]

/**
 * What the customer has: the total as large as on their own screen, so that
 * the two look at the same number, and under it what of each asset is free,
 * set aside for something, or on its way.
 *
 * A deposit that has not arrived is in none of it. It is in the card of what
 * is under way.
 */
export function CustomerMoney({ money }: { money: OpsCustomer['money'] }) {
  if (money === null) {
    return (
      <Section title="Money">
        <p className={MUTED}>
          The ledger does not answer right now, so the balances are not here. A
          freeze works without it.
        </p>
      </Section>
    )
  }
  const { asOf, total, positions } = money
  const held = positions.filter(({ quantity }) => !isZero(quantity))
  return (
    <Section title="Money" aside={`As of ${formatListTime(asOf)}`} flush>
      <div className="flex flex-col gap-1 p-4">
        {total === null ? (
          <>
            <p className="flex h-11 items-center text-h3 text-fg sm:h-14">
              Not known right now
            </p>
            <p className={MUTED}>
              There is no price for a share they hold. The amounts are right.
            </p>
          </>
        ) : (
          <MoneyFigure value={total} className="text-display text-fg" />
        )}
      </div>
      {held.length > 0 && (
        <DataTable
          columns={COLUMNS}
          rows={held}
          rowKey={({ asset }) => asset.code}
          caption="What they have, by asset"
          empty={{ title: 'Nothing yet' }}
          // Loaded with the customer, so there is no load to keep room for
          minHeight={0}
          className="border-t border-border"
        />
      )}
    </Section>
  )
}
