'use client'

import { useInfiniteQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId, useState } from 'react'

import {
  AmountDisplay,
  Button,
  DataTable,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useFocusAfter,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  amountDisplayOf,
  DIRECTION_LABELS,
  formatTime,
  HOLD_STATE_PILLS,
  holdListQueryOptions,
  type HoldListFilter,
  type HoldSummary,
} from './holds-query'

const VIEWS = {
  open: {
    label: 'Open',
    caption: 'Open holds, the one that has waited longest first',
    empty: {
      title: 'Nothing is waiting',
      description: 'A movement that a check flags shows up here.',
    },
  },
  decided: {
    label: 'Decided',
    caption: 'Decided holds, the latest decision first',
    empty: {
      title: 'Nothing was decided yet',
      description: 'Holds that were released or rejected show up here.',
    },
  },
} as const satisfies Partial<Record<HoldListFilter, unknown>>

type View = keyof typeof VIEWS

const isView = (value: string): value is View => Object.hasOwn(VIEWS, value)

/**
 * The holds that wait for a person, and the ones that were decided, a
 * page at a time. Each row links to the hold, where it is decided.
 *
 * Each tab has its panel, with its own list inside. Only the panel of
 * the chosen tab renders its list and asks for its holds.
 */
export function HoldsQueue() {
  const [view, setView] = useState<View>('open')

  return (
    <Tabs
      value={view}
      onValueChange={(value) => {
        if (isView(value)) setView(value)
      }}
    >
      <div className="px-4 pt-4">
        <TabsList aria-label="Which holds">
          {Object.entries(VIEWS).map(([value, { label }]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {Object.keys(VIEWS).map((value) => (
        <TabsContent key={value} value={value} className="mt-2">
          <HoldsList view={value as View} />
        </TabsContent>
      ))}
    </Tabs>
  )
}

/** A row link that moves on the client, as the app's other links do. */
function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const columnsFor = (view: View): DataTableColumn<HoldSummary>[] => [
  {
    id: 'amount',
    header: 'Amount',
    cell: (hold) => (
      <AmountDisplay value={hold.amount} {...amountDisplayOf(hold.asset)} />
    ),
  },
  {
    id: 'direction',
    header: 'Direction',
    cell: (hold) => DIRECTION_LABELS[hold.direction],
  },
  { id: 'reason', header: 'Why', cell: (hold) => hold.reasonLabel },
  {
    id: 'at',
    header: view === 'open' ? 'Waiting since' : 'Decided',
    numeric: true,
    cell: (hold) =>
      formatTime(
        view === 'open' ? hold.openedAt : (hold.decidedAt ?? hold.openedAt)
      ),
  },
  {
    id: 'state',
    header: 'State',
    cell: (hold) => {
      const pill = HOLD_STATE_PILLS[hold.state]
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
]

/**
 * One list of holds, in the panel of its tab.
 *
 * Show more moves focus to the link of the first row it added. On the
 * last page the button goes away, and focus would fall to the page.
 */
function HoldsList({ view }: { view: View }) {
  const holds = useInfiniteQuery(holdListQueryOptions(view))
  const rows = holds.data?.pages.flatMap((page) => page.holds) ?? []
  const { caption, empty } = VIEWS[view]
  const tableId = useId()
  const focusAfter = useFocusAfter()

  const showMore = async () => {
    const shown = rows.length
    const next = await holds.fetchNextPage()
    if (next.isError) return
    focusAfter(() =>
      document
        .getElementById(tableId)
        ?.querySelectorAll<HTMLElement>('[data-row-link]')
        .item(shown)
    )
  }

  return (
    <>
      {/* A load that failed with holds on screen keeps them */}
      {holds.isError && holds.data && (
        <p className="px-4 pb-2 text-body-sm text-fg-muted">
          The holds could not be loaded again. These are the ones loaded before.
        </p>
      )}
      <DataTable
        id={tableId}
        columns={columnsFor(view)}
        rows={rows}
        rowKey={(hold) => hold.id}
        rowHref={(hold) => `/ops/holds/${hold.id}`}
        linkAs={RowLink}
        caption={caption}
        loading={holds.isPending}
        error={
          showsLoadError(holds)
            ? {
                title: 'The holds did not load',
                description: errorMessage(
                  holds.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void holds.refetch(),
              }
            : null
        }
        empty={empty}
      />
      {rows.length > 0 && holds.hasNextPage && (
        <div className="border-t border-border p-4">
          <Button
            variant="outline"
            size="sm"
            loading={holds.isFetchingNextPage}
            onClick={() => void showMore()}
          >
            Show more
          </Button>
        </div>
      )}
    </>
  )
}
