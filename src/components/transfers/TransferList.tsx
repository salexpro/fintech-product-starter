'use client'

import { useInfiniteQuery } from '@tanstack/react-query'
import { ArrowLeftRight } from 'lucide-react'
import Link from 'next/link'

import { AmountDisplay, Button, Card, ContentState, Skeleton } from '@acme/ui'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import { readPolicy } from '~lib/api/query-policy'

import { displayOfAsset } from './transfer-form'
import {
  bodyOf,
  TRANSFER_POLL_MS,
  transfersQueryKey,
  type TransferPage,
} from './transfer-queries'
import { TransferStatusPill } from './TransferStatusPill'

const PAGE_SIZE = 20

const dateFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/**
 * The customer's deposits and withdrawals, newest first, a page at a
 * time. While one is under way the list asks again, as the page of a
 * single transfer does.
 */
export function TransferList() {
  const list = useInfiniteQuery({
    queryKey: transfersQueryKey,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }): Promise<TransferPage> => {
      const { data } = await api.GET('/api/v1/transfers', {
        params: {
          query: {
            limit: PAGE_SIZE,
            ...(pageParam ? { cursor: pageParam } : {}),
          },
        },
      })
      return bodyOf(data)
    },
    getNextPageParam: (page) => page.nextCursor,
    ...readPolicy('listTransfers'),
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.transfers.some((transfer) => !transfer.final)
      )
        ? TRANSFER_POLL_MS
        : false,
  })
  const transfers = list.data?.pages.flatMap((page) => page.transfers) ?? []

  return (
    <Card padding="none" className="overflow-hidden">
      <ContentState
        status={
          list.isPending
            ? 'loading'
            : list.isError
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
