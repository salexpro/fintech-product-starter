'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import {
  AmountDisplay,
  DataTable,
  ShortId,
  StatusPill,
  Timeline,
  type DataTableColumn,
} from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { formatTime } from '~components/ops/format'
import {
  CustomerCard,
  namedCustomer,
} from '~components/ops/record/CustomerCard'
import { Events } from '~components/ops/record/Events'
import {
  Fact,
  Facts,
  InWords,
  Section,
  times,
} from '~components/ops/record/parts'
import { Postings } from '~components/ops/record/Postings'
import { reasonInWords } from '~components/ops/record/reason-words'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { isOrderFinal } from '~domain/orders/order'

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
import { STUCK_LABELS, trimDecimal } from './record-parts'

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

/** Where the order stands, in a sentence or two. */
function Standing({ order }: { order: OpsOrder }) {
  if (isOrderFinal(order.state)) {
    return order.reasonCode ? (
      <InWords
        words={`${reasonInWords(order.reasonCode)}.`}
        code={order.reasonCode}
      />
    ) : (
      'It has ended.'
    )
  }
  return (
    <>
      {order.cancelRequested && 'The customer asked to cancel it. '}
      {order.stuck === 'polling_ended'
        ? 'It is still open at the broker, and nothing asks about it any more. It waits for a person.'
        : order.stuck === 'held_back'
          ? 'A dead event holds it back past its end. Requeue the event: it is below.'
          : order.state === 'created'
            ? 'The broker has not taken it yet.'
            : `The broker is asked about it until ${formatTime(order.pollingEndsAt)}.`}
    </>
  )
}

/** The order as the customer placed it, and what has come of it. */
function Terms({ order }: { order: OpsOrder }) {
  const buy = order.side === 'buy'
  return (
    <Section title="Order">
      <div className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
        <Facts className="sm:[--fact:4rem]">
          <Fact label="Type">{TYPE_LABELS[order.type]}</Fact>
          <Fact label="Filled">
            {`${trimDecimal(order.filledQuantity)} of ${trimDecimal(order.quantity)} shares`}
          </Fact>
          <Fact label="Placed" at={order.createdAt} />
          <Fact label="Expires" at={order.expiresAt} />
        </Facts>
        <Facts className="sm:[--fact:8.5rem]">
          {order.limitPrice !== null && (
            <Fact label="Limit price">
              <AmountDisplay value={order.limitPrice} {...price} />
            </Fact>
          )}
          {/* The limit is the worst price of a limit order */}
          {order.limitPrice !== order.worstPrice && (
            <Fact label="Worst price">
              <AmountDisplay value={order.worstPrice} {...price} />
            </Fact>
          )}
          <Fact label="Price when placed">
            <AmountDisplay value={order.quotePrice} {...price} />
          </Fact>
          {buy && (
            <Fact
              label={
                isOrderFinal(order.state)
                  ? 'Was set aside'
                  : 'Dollars set aside'
              }
            >
              <AmountDisplay value={order.lockedAmount} {...usd} />
            </Fact>
          )}
          <Fact label={buy ? 'Paid so far' : 'Received so far'}>
            <AmountDisplay value={order.filledAmount} {...usd} />
          </Fact>
        </Facts>
      </div>
    </Section>
  )
}

/** What the broker knows it by, and how it is asked about. */
function Broker({ order }: { order: OpsOrder }) {
  const asked = !order.stuck && !isOrderFinal(order.state)
  return (
    <Section title="Broker">
      <Facts>
        <Fact label="Reference">
          {order.brokerReference ? (
            <ShortId value={order.brokerReference} label="broker's reference" />
          ) : (
            'Not taken yet'
          )}
        </Fact>
        <Fact label="Asked">{times(order.attempt)}</Fact>
        {asked && <Fact label="Next time" at={order.nextAttemptAt} />}
        {asked && <Fact label="Asked until" at={order.pollingEndsAt} />}
        {order.stuck && (
          <Fact label="Asking stopped" at={order.pollingEndsAt} />
        )}
        <Fact label="Order id">
          <ShortId value={order.id} label="order id" />
        </Fact>
      </Facts>
    </Section>
  )
}

function OrderView({ order }: { order: OpsOrder }) {
  const headingId = useId()
  const { customer } = order
  // The button stays on the page after it ended the order, with the answer
  const [wasOpen] = useState(() => !isOrderFinal(order.state))

  return (
    <>
      <RecordHeader
        title={orderTitle(order)}
        owner={{ id: customer.id, name: order.customerName }}
        status={
          <>
            <StatusPill
              status={ORDER_STATE_PILLS[order.state]}
              label={ORDER_STATE_LABELS[order.state]}
            />
            {order.stuck && (
              <StatusPill status="held" label={STUCK_LABELS[order.stuck]} />
            )}
          </>
        }
      >
        <Standing order={order} />
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <CustomerCard
              customer={namedCustomer(customer, order.customerName)}
              more={{
                href: customerOrdersHref(customer.id),
                label: 'All their orders',
              }}
            />
            <Broker order={order} />
          </>
        }
        past={
          <>
            <Section title="Timeline">
              <Timeline steps={order.timeline} />
            </Section>
            <Postings postings={order.postings} />
            <Events events={order.events} />
            <AuditTrail trail={order.auditTrail} />
          </>
        }
      >
        {wasOpen && (
          <ActionsSection title="What to do" headingId={headingId}>
            <OrderActions order={order} headingId={headingId} />
          </ActionsSection>
        )}
        <Terms order={order} />
        {order.fills.length > 0 && (
          <Section title="Fills" flush>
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
        )}
      </RecordLayout>
    </>
  )
}

/**
 * One order, with what ops needs to understand it and end it: the
 * order and where it stands with the broker, the customer, the moves,
 * the fills, the journals, the outbox events and the audit trail.
 */
export function OrderDetail({ orderId }: { orderId: string }) {
  const order = useQuery(opsOrderQueryOptions(orderId))
  return (
    <RecordPage
      back={{ href: '/ops/orders', label: 'All orders' }}
      noun="order"
      query={order}
    >
      {(data) => <OrderView order={data} />}
    </RecordPage>
  )
}
