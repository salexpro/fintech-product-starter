'use client'

import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ArrowLeftRight } from 'lucide-react'
import Link from 'next/link'

import { AmountDisplay, Button, Card, ContentState, Skeleton } from '@acme/ui'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import {
  pollInterval,
  showsLoadError,
  stopOnClientError,
} from '~lib/api/polling'
import { readPolicy } from '~lib/api/query-policy'

import { displayOfAsset } from './transfer-form'
import {
  bodyOf,
  newestMovingOf,
  transfersQueryKey,
  type ApiTransfer,
  type TransferPage,
} from './transfer-queries'
import { TransferStatusPill } from './TransferStatusPill'
import { StaleNotice } from './TransferStatusView'

const PAGE_SIZE = 20

const dateFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/** One page of the list, after the cursor given, or the first. */
async function fetchPage(cursor: string | null): Promise<TransferPage> {
  const { data } = await api.GET('/api/v1/transfers', {
    params: {
      query: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) },
    },
  })
  return bodyOf(data)
}

/**
 * The rows to show: every loaded page, with the rows of the first page
 * as it was last read in place of older copies. Newest first, each
 * transfer once, as the server orders them.
 */
function newestFirst(
  first: readonly ApiTransfer[],
  loaded: readonly ApiTransfer[]
): ApiTransfer[] {
  const byId = new Map<string, ApiTransfer>()
  for (const transfer of [...loaded, ...first]) byId.set(transfer.id, transfer)
  return [...byId.values()].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
  )
}

/**
 * The customer's deposits and withdrawals, newest first, a page at a
 * time.
 *
 * While one on the first page is under way, the list asks again for
 * that page only, less often the longer it has waited (pollInterval).
 * Later pages are older rows: asking for each of them on every tick
 * would multiply the cost by the pages. Coming back to the tab reads
 * them all again. A check that fails leaves the list on screen.
 */
export function TransferList() {
  const list = useInfiniteQuery({
    queryKey: transfersQueryKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchPage(pageParam),
    getNextPageParam: (page) => page.nextCursor,
    ...readPolicy('listTransfers'),
  })
  const loadedFirst = list.data?.pages[0]
  const first = useQuery({
    queryKey: [...transfersQueryKey, 'first-page'],
    queryFn: () => fetchPage(null),
    ...readPolicy('listTransfers'),
    enabled: loadedFirst !== undefined,
    initialData: loadedFirst,
    initialDataUpdatedAt: list.dataUpdatedAt,
    refetchInterval: (query) => {
      const moving = newestMovingOf(query.state.data)
      if (moving === null || stopOnClientError(query.state.error)) {
        return false
      }
      return pollInterval({
        isFinal: false,
        lastChangedAt: moving,
        now: Date.now(),
      })
    },
  })
  const transfers = newestFirst(
    first.data?.transfers ?? [],
    list.data?.pages.flatMap((page) => page.transfers) ?? []
  )
  const stale = list.data !== undefined && (list.isError || first.isError)

  return (
    <Card padding="none" className="overflow-hidden">
      <ContentState
        status={
          list.isPending
            ? 'loading'
            : showsLoadError(list)
              ? 'error'
              : transfers.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="9rem"
        loadingLabel="Loading your transfers"
        loading={
          <div className="flex flex-col gap-3 p-6">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        }
        error={{
          title: 'Your transfers did not load',
          description: errorMessage(
            list.error,
            'Nothing was changed. Try again in a moment.'
          ),
          onRetry: () => void list.refetch(),
        }}
        empty={{
          icon: <ArrowLeftRight />,
          title: 'No transfers yet',
          description:
            'Your deposits and withdrawals show here once you make one.',
        }}
      >
        {stale && (
          <div className="border-b border-border px-6 py-3">
            <StaleNotice />
          </div>
        )}
        <ul className="flex flex-col">
          {transfers.map((transfer) => (
            <li
              key={transfer.id}
              className="border-t border-border first:border-t-0"
            >
              <Link
                href={`/app/transfers/${transfer.id}`}
                className="flex items-center justify-between gap-4 px-6 py-4 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex flex-col gap-0.5">
                  <span className="text-body-sm font-medium text-fg">
                    {transfer.kind === 'deposit' ? 'Deposit' : 'Withdrawal'}
                  </span>
                  <time
                    dateTime={transfer.createdAt}
                    className="text-caption text-fg-subtle"
                  >
                    {dateFormat.format(new Date(transfer.createdAt))}
                  </time>
                </span>
                <span className="flex flex-wrap items-center justify-end gap-3">
                  <AmountDisplay
                    value={transfer.amount}
                    {...displayOfAsset(
                      transfer.asset.code,
                      transfer.asset.scale
                    )}
                    className="font-medium text-fg"
                  />
                  <TransferStatusPill state={transfer.state} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {list.hasNextPage && (
          <div className="border-t border-border px-6 py-4">
            <Button
              variant="outline"
              size="sm"
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Show more
            </Button>
          </div>
        )}
      </ContentState>
    </Card>
  )
}
