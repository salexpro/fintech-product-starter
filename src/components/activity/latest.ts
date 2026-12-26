import { conversionPill } from '~components/convert/ConversionStatus'
import { orderPill } from '~components/trade/order-status'
import type { ApiOrder } from '~components/trade/types'
import type { ApiConversion } from '~components/convert/types'
import type { ApiTransfer } from '~components/transfers/transfer-queries'
import { transferPill } from '~components/transfers/TransferStatusPill'

import type { Standing } from './CompactRow'

/** How many the home page shows, and so how many of each list it needs. */
export const LATEST = 5

/** One thing that happened to the customer's money, whatever flow made it. */
export type Activity =
  | { kind: 'transfer'; id: string; at: string; transfer: ApiTransfer }
  | { kind: 'order'; id: string; at: string; order: ApiOrder }
  | { kind: 'conversion'; id: string; at: string; conversion: ApiConversion }

/**
 * The latest of three lists, newest first. Each list is newest first and
 * holds at least `most` when there are as many, so the latest of them
 * together are among these.
 */
export function latestActivity(
  lists: {
    transfers: readonly ApiTransfer[]
    orders: readonly ApiOrder[]
    conversions: readonly ApiConversion[]
  },
  most: number
): Activity[] {
  const all: Activity[] = [
    ...lists.transfers.map((transfer): Activity => ({
      kind: 'transfer',
      id: transfer.id,
      at: transfer.createdAt,
      transfer,
    })),
    ...lists.orders.map((order): Activity => ({
      kind: 'order',
      id: order.id,
      at: order.createdAt,
      order,
    })),
    ...lists.conversions.map((conversion): Activity => ({
      kind: 'conversion',
      id: conversion.id,
      at: conversion.createdAt,
      conversion,
    })),
  ]
  return all
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    .slice(0, most)
}

/** Where it stands, or null once it is simply done: then nothing is said. */
export function standingOf(activity: Activity): Standing | null {
  if (activity.kind === 'order') {
    const { displayState } = activity.order
    return displayState === 'filled' ? null : orderPill(displayState)
  }
  if (activity.kind === 'conversion') {
    const { displayState } = activity.conversion
    return displayState === 'confirmed' ? null : conversionPill(displayState)
  }
  const { state } = activity.transfer
  return state === 'completed' ? null : transferPill(state)
}
