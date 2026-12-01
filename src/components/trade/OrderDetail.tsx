'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import {
  AmountDisplay,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  Timeline,
  useAnnounce,
  useFocusAfter,
  type TimelineStep,
} from '@acme/ui'
import { balancesQueryKey } from '~components/balances/balances-query'
import { SHARE_SCALE } from '~domain/money/assets'
import { isOrderFinal } from '~domain/orders/order'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { createIdempotencyKeys } from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'
import { useSubmitGuard } from '~lib/api/submit-guard'
import { sendWrite } from '~lib/api/write'

import { orderPill, orderStatusText } from './order-status'
import { Price } from './Price'
import { StaleNotice } from './StaleNotice'
import { ORDERS_LIST_KEY, orderQueryOptions } from './queries'
import type { ApiOrder, ApiOrderFill, ApiTimelineEntry } from './types'

const dollars = (value: string) => (
  <AmountDisplay value={value} symbol="$" minDecimals={2} maxDecimals={2} />
)
const price = (value: string) => <Price value={value} />
const shares = (value: string, symbol: string) => (
  <AmountDisplay
    value={value}
    currency={symbol}
    minDecimals={0}
    maxDecimals={SHARE_SCALE}
  />
)
const when = (iso: string) =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso))

/** What the order is, in a few words: "Buy ACME", "Limit sell NOVA". */
export function orderTitle(order: Pick<ApiOrder, 'side' | 'type' | 'symbol'>) {
  const side = order.side === 'buy' ? 'Buy' : 'Sell'
  return order.type === 'limit'
    ? `Limit ${side.toLowerCase()} ${order.symbol}`
    : `${side} ${order.symbol}`
}

/**
 * The steps of the order for the Timeline: what happened, and while it
 * is open the step still to come.
 */
export function orderSteps(
  order: Pick<ApiOrder, 'state'>,
  timeline: readonly ApiTimelineEntry[]
): TimelineStep[] {
  const steps: TimelineStep[] = timeline.map((entry) => ({
    id: entry.id,
    title: entry.title,
    description: entry.description,
    at: entry.at,
    tone: entry.tone,
  }))
  if (!isOrderFinal(order.state)) {
    steps.push({ id: 'upcoming-filled', title: 'Filled', tone: 'upcoming' })
  }
  return steps
}

/**
 * The fills of an order. Below the small breakpoint each fill is a
 * stacked row, its shares and price on one line and its amount under
 * it, because four columns do not fit a phone: a fill of 66.123456
 * shares for $8,379.61 needs more than the card has at 320 px. From the
 * small breakpoint up it is a table. Only one of the two is shown, so
 * a screen reader meets the fills once.
 */
function Fills({ fills, symbol }: { fills: ApiOrderFill[]; symbol: string }) {
  return (
    <>
      <ul aria-label="Fills of this order" className="flex flex-col sm:hidden">
        {fills.map((fill) => (
          <li
            key={fill.id}
            className="flex flex-col gap-0.5 border-t border-border py-2 first:border-t-0"
          >
            <p className="text-body-sm text-fg">
              {shares(fill.quantity, symbol)} at {price(fill.price)}
            </p>
            <p className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-body-sm font-medium text-fg">
                {dollars(fill.amount)}
              </span>
              <span className="text-caption text-fg-muted">
                {when(fill.executedAt)}
              </span>
            </p>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full border-collapse text-body-sm">
          <caption className="sr-only">Fills of this order</caption>
          <thead>
            <tr className="text-caption text-fg-muted">
              <th scope="col" className="py-2 pr-4 text-left font-medium">
                When
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                Shares
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                Price
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {fills.map((fill) => (
              <tr key={fill.id} className="border-t border-border">
                <td className="py-2 pr-4">{when(fill.executedAt)}</td>
                <td className="py-2 pr-4 text-right">
                  {shares(fill.quantity, symbol)}
                </td>
                <td className="py-2 pr-4 text-right">{price(fill.price)}</td>
                <td className="py-2 text-right">{dollars(fill.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

/** Asks to stop the order. The result is whatever the server answers. */
function CancelButton({
  order,
  onCancelled,
}: {
  order: ApiOrder
  /** Once the server has the request. */
  onCancelled: () => void
}) {
  const queryClient = useQueryClient()
  const [keys] = useState(() => createIdempotencyKeys<{ orderId: string }>())
  const { guard, inFlight } = useSubmitGuard()
  const cancel = useMutation({
    ...writePolicy('cancelOrder', order.id),
    mutationFn: () =>
      sendWrite({
        keys,
        request: { orderId: order.id },
        send: async (header) => {
          const { data } = await api.POST('/api/v1/orders/{orderId}/cancel', {
            params: { header, path: { orderId: order.id } },
          })
          return data
        },
      }),
    onSuccess: () => {
      onCancelled()
      return queryClient.invalidateQueries({
        queryKey: orderQueryOptions(order.id).queryKey,
      })
    },
  })

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="outline"
        loading={inFlight || cancel.isPending}
        disabled={cancel.isSuccess}
        onClick={() =>
          // One cancel for two clicks in one frame; a failure shows below
          void guard(() => cancel.mutateAsync()).catch(() => {})
        }
      >
        Cancel order
      </Button>
      {cancel.isError && (
        <p role="alert" className="text-body-sm text-danger-100">
          {errorMessage(cancel.error)}
        </p>
      )}
    </div>
  )
}

export function OrderSummary({
  order,
  fills,
  timeline,
}: {
  order: ApiOrder
  fills: ApiOrderFill[]
  timeline: ApiTimelineEntry[]
}) {
  const pill = orderPill(order.displayState)
  const open = order.group === 'open'
  // The cancel button goes once the server has the request: focus moves
  // to the order's heading, and the screen says what happened
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfter = useFocusAfter()
  const announce = useAnnounce()
  const cancelled = () => {
    announce('Asked to cancel. The broker may still fill some of it first.')
    focusAfter(heading)
  }
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle
              as="h2"
              ref={heading}
              tabIndex={-1}
              className="outline-none"
            >
              {orderTitle(order)}
            </CardTitle>
            <StatusPill status={pill.status} label={pill.label} />
          </div>
          <CardDescription>{orderStatusText(order)}</CardDescription>
        </CardHeader>
        <InfoList>
          <InfoRow
            label="Shares"
            numeric
            value={shares(order.quantity, order.symbol)}
          />
          <InfoRow
            label="Filled"
            numeric
            value={shares(order.filledQuantity, order.symbol)}
          />
          {order.limitPrice && (
            <InfoRow
              label="Limit price"
              numeric
              value={price(order.limitPrice)}
            />
          )}
          <InfoRow
            label="Price when placed"
            numeric
            value={price(order.quotePrice)}
          />
          {/* Once the order ends, what was set aside has come back */}
          {order.side === 'buy' && open && (
            <InfoRow
              label="Set aside"
              numeric
              value={dollars(order.lockedAmount)}
            />
          )}
          <InfoRow
            label={
              order.side === 'buy'
                ? open
                  ? 'Cost so far'
                  : 'Cost'
                : open
                  ? 'Proceeds so far'
                  : 'Proceeds'
            }
            numeric
            emphasis
            value={dollars(order.filledAmount)}
          />
          {order.expiresAt && open && (
            <InfoRow label="Ends" value={when(order.expiresAt)} />
          )}
          <InfoRow label="Placed" value={when(order.createdAt)} />
        </InfoList>
        {open && !order.cancelRequested && (
          <div className="mt-4">
            <CancelButton order={order} onCancelled={cancelled} />
          </div>
        )}
      </Card>

      {fills.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle as="h2">Fills</CardTitle>
          </CardHeader>
          <Fills fills={fills} symbol={order.symbol} />
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle as="h2">Timeline</CardTitle>
        </CardHeader>
        <Timeline steps={orderSteps(order, timeline)} />
      </Card>
    </div>
  )
}

/**
 * One order, asked for again until it is final. When it ends, the
 * balances are loaded again, because the ledger has moved.
 */
export function OrderDetail({ orderId }: { orderId: string }) {
  const queryClient = useQueryClient()
  const order = useQuery(orderQueryOptions(orderId))
  const state = order.data?.order.state
  const final = state !== undefined && isOrderFinal(state)

  // Once per order that ends while it is on screen
  const refreshed = useRef(false)
  useEffect(() => {
    if (!final || refreshed.current) return
    refreshed.current = true
    void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
    void queryClient.invalidateQueries({ queryKey: ORDERS_LIST_KEY })
  }, [final, queryClient])

  return (
    <ContentState
      status={
        order.isPending ? 'loading' : showsLoadError(order) ? 'error' : 'ready'
      }
      minHeight="12rem"
      loadingLabel="Loading the order"
      loading={<Skeleton className="h-48 w-full" />}
      error={{
        title: 'The order did not load',
        description: errorMessage(order.error, 'Try again in a moment.'),
        onRetry: () => void order.refetch(),
      }}
    >
      <StaleNotice show={order.isError && order.data !== undefined} />
      {order.data && <OrderSummary {...order.data} />}
    </ContentState>
  )
}
