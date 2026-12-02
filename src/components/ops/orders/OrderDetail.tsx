'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'

import {
  AmountDisplay,
  ContentState,
  DataTable,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  Timeline,
  Typography,
  type DataTableColumn,
} from '@acme/ui'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { OrderActions } from './OrderActions'
import { orderTitle } from './OrdersList'
import {
  customerOrdersHref,
  opsOrderQueryOptions,
  ORDER_STATE_LABELS,
  ORDER_STATE_PILLS,
  TYPE_LABELS,
  type OpsOrder,
} from './orders-query'
import {
  AuditTrailList,
  EventsList,
  formatTime,
  Id,
  PostingsList,
  Section,
  STUCK_LABELS,
  trimDecimal,
} from './record-parts'

type Fill = OpsOrder['fills'][number]

const usd = { symbol: '$', minDecimals: 2 } as const
const price = { symbol: '$', minDecimals: 4 } as const

// The time names the fill, so it is the title of its card on a phone
const FILL_COLUMNS: DataTableColumn<Fill>[] = [
  { id: 'at', header: 'When', cell: (fill) => formatTime(fill.executedAt) },
  {
    id: 'quantity',
    header: 'Shares',
    numeric: true,
    cell: (fill) => trimDecimal(fill.quantity),
  },
  {
    id: 'price',
    header: 'Price',
    numeric: true,
    cell: (fill) => <AmountDisplay value={fill.price} {...price} />,
  },
  {
    id: 'amount',
    header: 'Dollars',
    numeric: true,
    cell: (fill) => <AmountDisplay value={fill.amount} {...usd} />,
  },
]

const CUSTOMER_STATUS_LABELS = {
  active: 'Active',
  restricted: 'Restricted',
  closed: 'Closed',
} as const

/** Where the order stands with the sweeper, in one sentence. */
function pollingSentence(order: OpsOrder): string {
  if (order.stuck === 'polling_ended') {
    return 'The sweeper stopped asking the broker about this order. It waits for a person.'
  }
  if (order.stuck === 'held_back') {
    return 'An unfinished event holds this order back past its end. Look at its events.'
  }
  if (order.state === 'created') {
    return 'The broker has not taken this order yet.'
  }
  if (order.state === 'submitted' || order.state === 'partially_filled') {
    return `The sweeper asks the broker about it until ${formatTime(order.pollingEndsAt)}.`
  }
  return 'This order has ended.'
}

function OrderView({ order }: { order: OpsOrder }) {
  const headingId = useId()
  const link =
    'self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {/* Takes focus when an answer closes the action */}
          <Typography
            variant="h2"
            as="h1"
            id={headingId}
            tabIndex={-1}
            className="rounded-control outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {orderTitle(order)}
          </Typography>
          <StatusPill
            status={ORDER_STATE_PILLS[order.state]}
            label={ORDER_STATE_LABELS[order.state]}
          />
          {order.stuck && (
            <StatusPill status="held" label={STUCK_LABELS[order.stuck]} />
          )}
        </div>
        <Typography tone="muted">{pollingSentence(order)}</Typography>
      </div>

      <Section title="End it at the broker">
        <OrderActions order={order} headingId={headingId} />
      </Section>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="The order">
          <InfoList>
            <InfoRow label="Order" value={<Id>{order.id}</Id>} />
            <InfoRow label="Type" value={TYPE_LABELS[order.type]} />
            <InfoRow
              label="Shares"
              numeric
              value={`${trimDecimal(order.filledQuantity)} of ${trimDecimal(order.quantity)} filled`}
            />
            {order.limitPrice !== null && (
              <InfoRow
                label="Limit price"
                numeric
                value={<AmountDisplay value={order.limitPrice} {...price} />}
              />
            )}
            <InfoRow
              label="Worst price"
              numeric
              value={<AmountDisplay value={order.worstPrice} {...price} />}
            />
            <InfoRow
              label="Quote when placed"
              numeric
              value={<AmountDisplay value={order.quotePrice} {...price} />}
            />
            {order.side === 'buy' && (
              <InfoRow
                label="Dollars set aside"
                numeric
                value={<AmountDisplay value={order.lockedAmount} {...usd} />}
              />
            )}
            <InfoRow
              label={order.side === 'buy' ? 'Cost so far' : 'Paid so far'}
              numeric
              value={<AmountDisplay value={order.filledAmount} {...usd} />}
            />
            <InfoRow label="Placed" value={formatTime(order.createdAt)} />
            {order.expiresAt && (
              <InfoRow label="Expires" value={formatTime(order.expiresAt)} />
            )}
            <InfoRow
              label="Customer asked to cancel"
              value={order.cancelRequested ? 'Yes' : 'No'}
            />
            {order.reasonCode && (
              <InfoRow label="Reason" value={<Id>{order.reasonCode}</Id>} />
            )}
          </InfoList>
        </Section>

        <Section title="The broker">
          <InfoList>
            <InfoRow
              label="Broker reference"
              value={
                order.brokerReference ? (
                  <Id>{order.brokerReference}</Id>
                ) : (
                  'None yet'
                )
              }
            />
            <InfoRow label="Times asked" numeric value={order.attempt} />
            <InfoRow label="Next ask" value={formatTime(order.nextAttemptAt)} />
            <InfoRow
              label="Polling stops"
              value={formatTime(order.pollingEndsAt)}
            />
          </InfoList>
        </Section>

        <Section title="Customer">
          <InfoList>
            <InfoRow
              label="Name"
              value={
                <span className="[overflow-wrap:anywhere]">
                  {order.customer.name ?? 'Unknown'}
                </span>
              }
            />
            <InfoRow
              label="Email"
              value={
                <span className="[overflow-wrap:anywhere]">
                  {order.customer.email ?? 'Unknown'}
                </span>
              }
            />
            <InfoRow
              label="Account"
              value={CUSTOMER_STATUS_LABELS[order.customer.status]}
            />
            <InfoRow label="Customer" value={<Id>{order.customer.id}</Id>} />
          </InfoList>
          <Link href={customerOrdersHref(order.customer.id)} className={link}>
            Their orders
          </Link>
        </Section>

        <Section title="Timeline">
          <Timeline steps={order.timeline} />
        </Section>
      </div>

      <Section title="Fills">
        <DataTable
          columns={FILL_COLUMNS}
          rows={order.fills}
          rowKey={(fill) => fill.id}
          caption="The fills of the order, oldest first"
          empty={{ title: 'Nothing has filled' }}
          // Loaded with the order, so there is no load to keep room for
          minHeight={0}
        />
      </Section>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="Ledger">
          <PostingsList postings={order.postings} />
        </Section>
        <Section title="Outbox events">
          <EventsList events={order.events} />
        </Section>
      </div>

      <Section title="Audit trail">
        <AuditTrailList trail={order.auditTrail} />
      </Section>
    </div>
  )
}

/**
 * One order, with what ops needs to understand it and end it: the
 * order and where it stands with the broker, the customer, the moves,
 * the fills, the journals, the outbox events and the audit trail.
 */
export function OrderDetail({ orderId }: { orderId: string }) {
  const order = useQuery(opsOrderQueryOptions(orderId))
  const missing = isApiError(order.error) && order.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/ops/orders"
        className="self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        All orders
      </Link>
      {/* A load that failed with an order on screen keeps the order */}
      {order.isError && order.data && (
        <Typography variant="body-sm" tone="muted">
          This order could not be loaded again. It is shown as it was when it
          last loaded.
        </Typography>
      )}
      <ContentState
        status={
          order.isPending
            ? 'loading'
            : showsLoadError(order)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the order"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing ? 'There is no such order' : 'The order did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(order.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void order.refetch(),
        }}
      >
        {order.data && <OrderView order={order.data} />}
      </ContentState>
    </div>
  )
}
