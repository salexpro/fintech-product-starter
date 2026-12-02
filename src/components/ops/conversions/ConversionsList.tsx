'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useId } from 'react'

import {
  AmountDisplay,
  DataTable,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type DataTableColumn,
} from '@acme/ui'
import { CONVERSION_STATES } from '~domain/conversions/conversion'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import {
  amountDisplayOf,
  formatTime,
  RowLink,
  STUCK_LABELS,
} from '~components/ops/orders/record-parts'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { useUrlState } from '~lib/url-state'

import {
  CONVERSION_STATE_LABELS,
  CONVERSION_STATE_PILLS,
  conversionFilters,
  conversionListQueryOptions,
  conversionView,
  DIRECTION_LABELS,
  type OpsConversionSummary,
} from './conversions-query'

const VIEWS = {
  stuck: {
    label: 'Stuck',
    caption: 'Conversions the sweeper left for a person, the oldest first',
    empty: {
      title: 'Nothing is stuck',
      description:
        'A conversion the issuer has not ended after a day of polling, or one a dead event holds back, shows up here.',
    },
  },
  all: {
    label: 'All',
    caption: 'Every conversion, the newest first',
    empty: {
      title: 'No conversions yet',
      description: 'Conversions customers ask for show up here.',
    },
  },
} as const

type View = keyof typeof VIEWS

const isView = (value: string): value is View => Object.hasOwn(VIEWS, value)

const columnsFor = (view: View): DataTableColumn<OpsConversionSummary>[] => [
  {
    id: 'amount',
    header: 'Amount',
    cell: (conversion) => (
      <AmountDisplay value={conversion.usdAmount} {...amountDisplayOf('USD')} />
    ),
  },
  {
    id: 'direction',
    header: 'Direction',
    cell: (conversion) => DIRECTION_LABELS[conversion.direction],
  },
  {
    id: 'state',
    header: 'State',
    cell: (conversion) => (
      <StatusPill
        status={CONVERSION_STATE_PILLS[conversion.state]}
        label={CONVERSION_STATE_LABELS[conversion.state]}
      />
    ),
  },
  {
    id: 'stuck',
    header: view === 'stuck' ? 'Why' : 'Stuck',
    cell: (conversion) =>
      conversion.stuck ? STUCK_LABELS[conversion.stuck] : 'No',
  },
  {
    id: 'customer',
    header: 'Customer',
    hideOnSmall: true,
    cell: (conversion) => (
      <code className="text-body-sm">{conversion.customerId.slice(0, 8)}</code>
    ),
  },
  {
    id: 'requested',
    header: 'Requested',
    numeric: true,
    cell: (conversion) => formatTime(conversion.createdAt),
  },
]

const STATE_OPTIONS = [
  { value: 'any', label: 'Any state' },
  ...CONVERSION_STATES.map((state) => ({
    value: state,
    label: CONVERSION_STATE_LABELS[state],
  })),
]

const DIRECTION_OPTIONS = [
  { value: 'any', label: 'Both ways' },
  { value: 'mint', label: DIRECTION_LABELS.mint },
  { value: 'burn', label: DIRECTION_LABELS.burn },
]

const FIND_OPTIONS = [
  { value: 'conversion', label: 'Conversion id' },
  { value: 'customer', label: 'Customer id' },
]

/**
 * Every conversion, or the ones the sweeper left for a person, a page
 * at a time, with the view, the filters and the page in the URL. Each
 * row links to the conversion.
 */
export function ConversionsList() {
  const tab = useUrlState(conversionView)
  const filters = useUrlState(conversionFilters)
  const { view } = tab.values
  const conversions = useQuery({
    ...conversionListQueryOptions(view, filters.values, filters.cursor),
    // The page before stays on screen while the next one loads
    placeholderData: keepPreviousData,
  })
  const tableId = useId()
  const rows = conversions.data?.conversions ?? []
  const findLabel =
    filters.values.find === 'customer' ? 'Customer id' : 'Conversion id'

  return (
    <Tabs
      value={view}
      // Each view is a history entry, so a tab changes on a press, not
      // on focus: an arrow key moves focus and adds no entry
      activationMode="manual"
      onValueChange={(value) => {
        if (isView(value)) tab.set({ view: value })
      }}
    >
      <div className="flex flex-col gap-4 px-4 pt-4">
        <TabsList aria-label="Which conversions">
          {Object.entries(VIEWS).map(([value, { label }]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <FilterBar
          state={filters}
          label="Filter conversions"
          selects={[
            { key: 'state', label: 'State', options: STATE_OPTIONS },
            {
              key: 'direction',
              label: 'Direction',
              options: DIRECTION_OPTIONS,
            },
            { key: 'find', label: 'Find by', options: FIND_OPTIONS },
          ]}
          search={{
            key: 'id',
            label: findLabel,
            hint: 'The id in full, as the record shows it.',
            invalidMessage: 'That is not an id. Paste it in full.',
          }}
        />
      </div>
      {Object.keys(VIEWS).map((value) => (
        <TabsContent key={value} value={value} className="mt-2">
          {value === view && (
            <>
              {/* A load that failed with conversions on screen keeps them */}
              {conversions.isError && conversions.data && (
                <p className="px-4 pb-2 text-body-sm text-fg-muted">
                  The conversions could not be loaded again. These are the ones
                  loaded before.
                </p>
              )}
              <DataTable
                id={tableId}
                columns={columnsFor(view)}
                rows={rows}
                rowKey={(conversion) => conversion.id}
                rowHref={(conversion) => `/ops/conversions/${conversion.id}`}
                linkAs={RowLink}
                caption={VIEWS[view].caption}
                loading={conversions.isPending}
                error={
                  showsLoadError(conversions)
                    ? {
                        title: 'The conversions did not load',
                        description: errorMessage(
                          conversions.error,
                          'Try again in a moment.'
                        ),
                        onRetry: () => void conversions.refetch(),
                      }
                    : null
                }
                empty={
                  filters.filtered
                    ? {
                        title: 'No conversions match',
                        description: 'Change the filters, or clear them.',
                      }
                    : VIEWS[view].empty
                }
              />
            </>
          )}
        </TabsContent>
      ))}
      <CursorPager
        state={filters}
        nextCursor={conversions.data?.nextCursor}
        loading={conversions.isPending || conversions.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of conversions"
        className="border-t border-border p-4"
      />
    </Tabs>
  )
}
