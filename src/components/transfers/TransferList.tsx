'use client'

import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ArrowDownUp } from 'lucide-react'
import { useRef } from 'react'

import { Button, Card, ContentState, Skeleton, useFocusAfter } from '@acme/ui'
import { MovementRow } from '~components/activity/MovementRow'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import {
  pollInterval,
  showsLoadError,
  stopOnClientError,
} from '~lib/api/polling'
import { readPolicy } from '~lib/api/query-policy'

import { TRANSFERS_PER_PAGE } from './list-size'
import {
  bodyOf,
  newestMovingOf,
  transfersQueryKey,
  type ApiTransfer,
  type TransferPage,
} from './transfer-queries'
import {
  counterpartyOf,
  TransferAmount,
  TransferIcon,
  transferWord,
} from './transfer-row'
import { TransferStatusPill } from './TransferStatusPill'
import { StaleNotice } from './TransferStatusView'

/** One page of the list, after the cursor given, or the first. */
async function fetchPage(cursor: string | null): Promise<TransferPage> {
  const { data } = await api.GET('/api/v1/transfers', {
    params: {
      query: { limit: TRANSFERS_PER_PAGE, ...(cursor ? { cursor } : {}) },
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
  const rows = useRef<HTMLUListElement>(null)
  const focusAfter = useFocusAfter()

  // On the last page Show more goes away: focus the first line it added
  const showMore = () => {
    const known = transfers.length
    void list.fetchNextPage().then((result) => {
      if (result.hasNextPage) return
      focusAfter(() => rows.current?.querySelectorAll('a')[known] ?? null)
    })
  }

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
        minHeight="13rem"
        loadingLabel="Loading your transfers"
        loading={
          <div className="flex flex-col gap-8 px-4 py-4 sm:px-6">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-8 w-full" />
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
          icon: <ArrowDownUp />,
          title: 'No transfers yet',
          description:
            'Your deposits and withdrawals show here once you make one.',
        }}
      >
        {stale && (
          <div className="border-b border-border px-4 py-3 sm:px-6">
            <StaleNotice />
          </div>
        )}
        <ul ref={rows} className="flex flex-col">
          {transfers.map((transfer) => (
            <li
              key={transfer.id}
              className="border-t border-border first:border-t-0"
            >
              <MovementRow
                href={`/app/transfers/${transfer.id}`}
                icon={<TransferIcon kind={transfer.kind} />}
                title={transferWord(transfer)}
                detail={counterpartyOf(transfer)}
                shortDetail={counterpartyOf(transfer, { short: true })}
                at={transfer.createdAt}
                status={<TransferStatusPill quiet state={transfer.state} />}
                amount={<TransferAmount transfer={transfer} />}
              />
            </li>
          ))}
        </ul>
        {list.hasNextPage && (
          <div className="border-t border-border p-3">
            <Button
              variant="ghost"
              fullWidth
              loading={list.isFetchingNextPage}
              onClick={showMore}
            >
              Show more
            </Button>
          </div>
        )}
      </ContentState>
    </Card>
  )
}
