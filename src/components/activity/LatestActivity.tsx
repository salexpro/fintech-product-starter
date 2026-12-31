'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'

import {
  AmountDisplay,
  AssetMark,
  Card,
  CardTitle,
  cn,
  ContentState,
  Skeleton,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { portfolioQueryKey } from '~components/balances/portfolio-queries'
import { conversionTitle } from '~components/convert/ConversionStatus'
import { OrderAmount, orderWords } from '~components/trade/order-row'
import {
  counterpartyOf,
  TransferAmount,
  TransferIcon,
  transferWord,
} from '~components/transfers/transfer-row'
import { INSTRUMENTS } from '~domain/money/assets'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  latestConversionsQueryOptions,
  latestOrdersQueryOptions,
  latestTransfersQueryOptions,
} from './activity-queries'
import { LATEST, latestActivity, standingOf, type Activity } from './latest'
import { CompactRow } from './CompactRow'
import { MovementIcon } from './MovementIcon'

interface Row {
  href: string
  icon: ReactNode
  /** What happened. */
  title: ReactNode
  /** With what or whom. */
  detail: string
  amount: ReactNode
}

function rowOf(activity: Activity): Row {
  if (activity.kind === 'transfer') {
    const { transfer } = activity
    return {
      href: `/app/transfers/${transfer.id}`,
      icon: <TransferIcon kind={transfer.kind} />,
      title: transferWord(transfer),
      detail: counterpartyOf(transfer, { short: true }),
      amount: <TransferAmount transfer={transfer} />,
    }
  }
  if (activity.kind === 'order') {
    const { order } = activity
    return {
      href: `/app/orders/${order.id}`,
      icon: <AssetMark code={order.symbol} kind="equity" />,
      title: orderWords(order),
      detail: INSTRUMENTS[order.symbol].name,
      amount: <OrderAmount order={order} />,
    }
  }
  const { conversion } = activity
  return {
    href: `/app/convert?conversion=${conversion.id}`,
    icon: <MovementIcon direction="swap" />,
    title: conversionTitle(conversion),
    detail: 'Conversion',
    amount: <AmountDisplay value={conversion.usdAmount} symbol="$" />,
  }
}

/**
 * Asks for the total again each time something on the list went on. At
 * rest the total is asked for every few seconds only, and it must not
 * stay behind a list that says "Completed" already.
 */
function useTotalToo(rows: readonly Activity[], isReady: boolean) {
  const queryClient = useQueryClient()
  const standing = isReady
    ? rows.map((row) => `${row.id} ${standingOf(row)?.label}`).join()
    : null
  const seen = useRef(standing)
  useEffect(() => {
    if (standing === null || standing === seen.current) return
    const isFirstLook = seen.current === null
    seen.current = standing
    if (isFirstLook) return
    void queryClient.invalidateQueries({ queryKey: portfolioQueryKey })
  }, [standing, queryClient])
}

/**
 * The last things that happened to the customer's money: transfers,
 * orders and conversions in one list, newest first. A row says when, and
 * where something is not simply done it says that instead.
 */
export function LatestActivity({ className }: { className?: string }) {
  const transfers = useQuery(latestTransfersQueryOptions)
  const orders = useQuery(latestOrdersQueryOptions)
  const conversions = useQuery(latestConversionsQueryOptions)
  const all = [transfers, orders, conversions]
  const failed = all.filter(showsLoadError)
  const rows = latestActivity(
    {
      transfers: transfers.data?.transfers ?? [],
      orders: orders.data?.orders ?? [],
      conversions: conversions.data?.conversions ?? [],
    },
    LATEST
  )

  const status =
    failed.length > 0
      ? 'error'
      : all.some((query) => query.isPending)
        ? 'loading'
        : rows.length === 0
          ? 'empty'
          : 'ready'
  useTotalToo(rows, status === 'empty' || status === 'ready')

  return (
    <Card padding="none" className={cn('overflow-hidden', className)}>
      <div className="flex items-baseline justify-between px-4 py-4 sm:px-6">
        <CardTitle as="h2">Latest activity</CardTitle>
        {status !== 'empty' && (
          <Link
            href="/app/transfers"
            // Three letters are a small target: the padding makes it 24 px
            className="-m-1 rounded-sm p-1 text-label text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            All transfers
          </Link>
        )}
      </div>
      <ContentState
        status={status}
        minHeight="12rem"
        loadingLabel="Loading the latest"
        loading={
          <div className="flex flex-col gap-3 px-4 pb-6 sm:px-6">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        }
        error={{
          title: 'This did not load',
          description: errorMessage(
            failed[0]?.error,
            'Nothing was changed. Try again in a moment.'
          ),
          onRetry: () => failed.forEach((query) => void query.refetch()),
        }}
        empty={{
          icon: <History />,
          title: 'Nothing yet',
          description: 'Deposits, orders and conversions show here.',
        }}
      >
        <ul>
          {rows.map((activity) => (
            <li key={activity.id}>
              <CompactRow
                {...rowOf(activity)}
                at={activity.at}
                standing={standingOf(activity)}
              />
            </li>
          ))}
        </ul>
      </ContentState>
    </Card>
  )
}
