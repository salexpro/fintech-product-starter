import type { ReactNode } from 'react'

import { AmountDisplay, AssetMark, StatusPill } from '@acme/ui'
import { MovementRow } from '~components/activity/MovementRow'
import { isZero } from '~components/balances/display'
import { INSTRUMENTS, SHARE_SCALE } from '~domain/money/assets'

import { orderPill } from './order-status'
import type { ApiOrder } from './types'

type RowFacts = Pick<
  ApiOrder,
  'side' | 'symbol' | 'quantity' | 'filledQuantity' | 'filledAmount'
>

export function Shares({ value, symbol }: { value: string; symbol: string }) {
  return (
    <AmountDisplay
      value={value}
      currency={symbol}
      minDecimals={0}
      maxDecimals={SHARE_SCALE}
    />
  )
}

/**
 * What an order did, or is there to do: "Bought 2 ACME" once something
 * has filled, "Buy 4 NOVA" before that.
 */
export function orderWords(order: RowFacts): ReactNode {
  const { side, symbol, quantity, filledQuantity } = order
  const isBuy = side === 'buy'
  return isZero(filledQuantity) ? (
    <>
      {isBuy ? 'Buy' : 'Sell'} <Shares value={quantity} symbol={symbol} />
    </>
  ) : (
    <>
      {isBuy ? 'Bought' : 'Sold'}{' '}
      <Shares value={filledQuantity} symbol={symbol} />
    </>
  )
}

/**
 * The dollars an order has moved, with their sign. Nothing while nothing
 * has filled: an estimate would look like money that moved.
 */
export function OrderAmount({ order }: { order: RowFacts }) {
  if (isZero(order.filledQuantity)) return null
  return (
    <AmountDisplay
      value={
        order.side === 'buy' ? `-${order.filledAmount}` : order.filledAmount
      }
      symbol="$"
      sign="always"
    />
  )
}

/** An order as a line of a list. */
export function OrderRow({ order }: { order: ApiOrder }) {
  return (
    <MovementRow
      href={`/app/orders/${order.id}`}
      icon={<AssetMark code={order.symbol} kind="equity" />}
      title={orderWords(order)}
      detail={
        order.limitPrice === null
          ? INSTRUMENTS[order.symbol].name
          : `${INSTRUMENTS[order.symbol].name}, limit order`
      }
      shortDetail={INSTRUMENTS[order.symbol].name}
      at={order.createdAt}
      status={<StatusPill quiet {...orderPill(order.displayState)} />}
      amount={<OrderAmount order={order} />}
    />
  )
}
