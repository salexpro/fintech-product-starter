'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import {
  ORDER_CANCEL_NOTE_LABELS,
  ORDER_CANCEL_NOTES,
  type OrderCancelNote,
} from '~domain/orders/ops-gate'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { api } from '~lib/api/client'
import type { StepUpApproval } from '~lib/auth/step-up-ui'
import { approving } from '~lib/auth/with-step-up'

import {
  opsOrderQueryOptions,
  ORDER_STATE_LABELS,
  type OpsOrder,
} from './orders-query'
import { orderTitle } from './OrdersList'

const CANCEL_AT_BROKER = '/api/ops/v1/orders/{orderId}/cancel-at-broker'

const NOTES = ORDER_CANCEL_NOTES.map((value) => ({
  value,
  label: ORDER_CANCEL_NOTE_LABELS[value],
}))

/** What the code is for, for a person to check above it: this order alone. */
const cancelApproval = (
  order: OpsOrder,
  note: OrderCancelNote
): StepUpApproval => ({
  title: `Cancel at the broker: ${orderTitle(order)}`,
  facts: [
    {
      label: 'Customer',
      value: order.customerName ?? order.customer.email ?? 'Unknown',
    },
    { label: 'Why', value: ORDER_CANCEL_NOTE_LABELS[note] },
  ],
})

const ENDED = ['filled', 'cancelled', 'rejected', 'expired'] as const

const isEnded = (state: OpsOrder['state']) =>
  (ENDED as readonly string[]).includes(state)

/**
 * Cancel at the broker, for one order. It is disabled with the gate's
 * reason when the server would refuse it, such as for an order the
 * sweeper still asks about, with the time it has left. It asks for an
 * authenticator code, and for why, from a fixed list. The rest, from
 * the write to what the person is told, is OpsActions.
 *
 * The answer is the order as the broker left it: cancelled, filled if
 * a fill came first, or still open if the broker has not ended it yet.
 * So the notice says to read the order, not that it was cancelled, and
 * a line under it says when the order is still open.
 */
export function OrderActions({
  order,
  headingId,
}: {
  order: OpsOrder
  headingId: string
}) {
  const queryClient = useQueryClient()
  const detail = opsOrderQueryOptions(order.id)
  // The last answer left the order open at the broker
  const [answeredOpen, setAnsweredOpen] = useState(false)

  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const staleMessage = () => {
    // Loaded again before this is asked, so this is the fresh copy
    const fresh = queryClient.getQueryData<OpsOrder>(detail.queryKey)
    return fresh && isEnded(fresh.state)
      ? `This order was ${ORDER_STATE_LABELS[fresh.state].toLowerCase()} while you were looking at it. The latest version is shown now. There is nothing left to cancel.`
      : undefined
  }

  return (
    <div className="flex flex-col gap-3">
      <OpsActions
        record={order}
        refetch={refetch}
        staleMessage={staleMessage}
        focusOnClose={headingId}
        permission="ops:orders:resolve"
        readOnlyMessage="Your role can look at orders but cannot end them at the broker."
        actions={[
          opsAction({
            id: 'cancelAtBroker',
            label: 'Cancel at the broker',
            description:
              'The broker is asked to stop it. What has filled stands, and what is left of the money or the shares set aside goes back to the customer.',
            gate: order.actions.cancelAtBroker,
            operationId: 'cancelOrderAtBroker',
            variant: 'danger',
            confirm: {
              title: 'Cancel this order at the broker?',
              description:
                'A fill that came first stands. What is left of the money or the shares set aside goes back to the customer.',
              confirmLabel: 'Cancel at the broker',
              tone: 'danger',
              note: {
                label: 'Why',
                placeholder: 'Choose a reason',
                options: NOTES,
                missing: 'Choose why it is ended.',
              },
            },
            send: async (body, header) => {
              const { data } = await approving(
                cancelApproval(order, body.note),
                api.POST(CANCEL_AT_BROKER, {
                  params: { path: { orderId: order.id }, header },
                  body,
                })
              )
              // A failure is thrown by the client, so an answer is here
              if (!data) throw new Error('No answer')
              return data
            },
            onDone: (next) => {
              setAnsweredOpen(!isEnded(next.state))
              queryClient.setQueryData(detail.queryKey, next)
            },
            success:
              'The broker answered. The order below shows where it stands.',
          }),
        ]}
      />
      {answeredOpen && !isEnded(order.state) && (
        <p className="text-body-sm text-fg-muted">
          The broker has not ended this order yet. Look again later, and press
          again if it is still open: the broker gets the same cancel.
        </p>
      )}
    </div>
  )
}
