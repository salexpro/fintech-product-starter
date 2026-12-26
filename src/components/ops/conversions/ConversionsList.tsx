'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'

import {
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type DataTableColumn,
} from '@acme/ui'
import { CONVERSION_STATES } from '~domain/conversions/conversion'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { CustomerName, RowLink } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/ListPage'
import { STUCK_LABELS } from '~components/ops/orders/record-parts'
import { useUrlState, type UrlState } from '~lib/url-state'

import {
  CONVERSION_STATE_LABELS,
  CONVERSION_STATE_PILLS,
  conversionFilters,
  conversionListQueryOptions,
  conversionView,
  customerConversionsHref,
  DIRECTION_LABELS,
  type ConversionView,
  type OpsConversionSummary,
} from './conversions-query'

const VIEWS = {
  stuck: {
    label: 'Stuck',
    caption: 'Conversions that background work gave up on, the oldest first',
    empty: {
      title: 'Nothing is stuck',
      description:
        'A conversion the issuer has not ended within a day, or one behind a dead event, shows up here.',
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
} as const satisfies Record<ConversionView, object>

const isView = (value: string): value is ConversionView =>
  Object.hasOwn(VIEWS, value)

const columns: DataTableColumn<OpsConversionSummary>[] = [
  {
    id: 'amount',
    header: 'Amount',
    width: '8rem',
    amount: (conversion) => ({
      value: conversion.usdAmount,
      ...amountDisplayOf('USD'),
    }),
  },
  {
    id: 'direction',
    header: 'Direction',
    width: '10rem',
    onSmall: 'line',
    cell: (conversion) => DIRECTION_LABELS[conversion.direction],
  },
  {
    id: 'customer',
    header: 'Customer',
    width: '9rem',
    onSmall: 'line',
    cell: ({ customerId, customerName }) => (
      <CustomerName
        id={customerId}
        name={customerName}
        href={customerConversionsHref(customerId)}
      />
    ),
  },
  {
    id: 'state',
    header: 'State',
    grow: true,
    onSmall: 'aside',
    cell: ({ state, stuck }) => (
      <>
        <StatusPill
          status={CONVERSION_STATE_PILLS[state]}
          label={CONVERSION_STATE_LABELS[state]}
        />
        {stuck && (
          <span className="ml-2 hidden text-fg-muted sm:inline">
            {STUCK_LABELS[stuck]}
          </span>
        )}
      </>
    ),
  },
  {
    id: 'stuck',
    header: 'Why',
    smallOnly: true,
    cell: ({ stuck }) => stuck && STUCK_LABELS[stuck],
  },
  {
    id: 'requested',
    header: 'Requested',
    numeric: true,
    width: '8.5rem',
    onSmall: 'line',
    cell: (conversion) => formatListTime(conversion.createdAt),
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
  { value: 'any', label: 'Any direction' },
  { value: 'mint', label: DIRECTION_LABELS.mint },
  { value: 'burn', label: DIRECTION_LABELS.burn },
]

/**
 * Every conversion, or the ones background work left for a person, a page
 * at a time, with the view, the filters and the page in the URL. Each
 * row links to the conversion.
 */
export function ConversionsList() {
  const tab = useUrlState(conversionView)
  const filters = useUrlState(conversionFilters)
  const { view } = tab.values

  return (
    <Tabs
      value={view}
      onValueChange={(value) => {
        if (isView(value)) tab.set({ view: value })
      }}
    >
      <Toolbar
        tabs={
          <TabsList aria-label="Which conversions">
            {Object.entries(VIEWS).map(([value, { label }]) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        }
      >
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
          ]}
          search={{
            key: 'id',
            label: 'Conversion or customer id',
            hint: 'The id in full, as the record shows it.',
            invalidMessage: 'That is not an id. Paste it in full.',
          }}
        />
      </Toolbar>
      {(Object.keys(VIEWS) as ConversionView[]).map((value) => (
        <TabsContent key={value} value={value} className="mt-0">
          <ConversionsPanel view={value} filters={filters} />
        </TabsContent>
      ))}
    </Tabs>
  )
}

function ConversionsPanel({
  view,
  filters,
}: {
  view: ConversionView
  filters: UrlState<(typeof conversionFilters)['shape']>
}) {
  const query = useQuery({
    ...conversionListQueryOptions(view, filters.values, filters.cursor),
    // The page before stays on screen while the next one loads
    placeholderData: keepPreviousData,
  })
  return (
    <RecordTable
      what="conversions"
      query={query}
      rows={query.data?.conversions}
      state={filters}
      columns={columns}
      rowKey={(conversion) => conversion.id}
      rowHref={(conversion) => `/ops/conversions/${conversion.id}`}
      linkAs={RowLink}
      caption={VIEWS[view].caption}
      empty={
        filters.filtered
          ? {
              title: 'No conversions match',
              description: 'Change the filters, or clear them.',
            }
          : VIEWS[view].empty
      }
    />
  )
}
