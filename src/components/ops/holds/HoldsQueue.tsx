'use client'

import { useInfiniteQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useRef, useState } from 'react'

import {
  AmountDisplay,
  Button,
  ContentState,
  Skeleton,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useFocusAfter,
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
} from './holds-query'

const cell = 'px-4 py-3 align-top'
const heading =
  'px-4 py-2.5 text-left text-caption font-medium whitespace-nowrap text-fg-muted'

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
  const body = useRef<HTMLTableSectionElement>(null)
  const focusAfter = useFocusAfter()

  const showMore = async () => {
    const shown = rows.length
    const next = await holds.fetchNextPage()
    if (next.isError) return
    focusAfter(() =>
      body.current?.querySelectorAll('tr').item(shown)?.querySelector('a')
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
      <ContentState
        status={
          holds.isPending
            ? 'loading'
            : showsLoadError(holds)
              ? 'error'
              : rows.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="12rem"
        loadingLabel="Loading holds"
        loading={
          <div className="flex flex-col gap-3 p-4">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        }
        error={{
          title: 'The holds did not load',
          description: errorMessage(holds.error, 'Try again in a moment.'),
          onRetry: () => void holds.refetch(),
        }}
        empty={empty}
      >
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-xl border-collapse text-body-sm">
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={heading}>
                  Amount
                </th>
                <th scope="col" className={heading}>
                  Why
                </th>
                <th scope="col" className={heading}>
                  {view === 'open' ? 'Waiting since' : 'Decided'}
                </th>
                <th scope="col" className={heading}>
                  State
                </th>
              </tr>
            </thead>
            <tbody ref={body}>
              {rows.map((hold) => {
                const pill = HOLD_STATE_PILLS[hold.state]
                return (
                  <tr
                    key={hold.id}
                    className="border-b border-border last:border-b-0"
                  >
                    <th scope="row" className={`${cell} text-left font-normal`}>
                      <Link
                        href={`/ops/holds/${hold.id}`}
                        className="rounded-control font-medium text-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <AmountDisplay
                          value={hold.amount}
                          {...amountDisplayOf(hold.asset)}
                        />
                      </Link>
                      <span className="block text-fg-muted">
                        {DIRECTION_LABELS[hold.direction]}
                      </span>
                    </th>
                    <td className={cell}>{hold.reasonLabel}</td>
                    <td className={`${cell} whitespace-nowrap text-fg-muted`}>
                      {formatTime(
                        view === 'open'
                          ? hold.openedAt
                          : (hold.decidedAt ?? hold.openedAt)
                      )}
                    </td>
                    <td className={cell}>
                      <StatusPill status={pill.status} label={pill.label} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {holds.hasNextPage && (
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
      </ContentState>
    </>
  )
}
