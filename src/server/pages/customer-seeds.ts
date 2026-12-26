import 'server-only'

import type { InstrumentSymbol } from '~domain/money/assets'
import { conversionView, listCustomerConversions } from '~server/conversions'
import type { Db } from '~server/db/client'
import {
  encodeOrderCursor,
  listCustomerOrders,
  orderView,
} from '~server/orders'
import { portfolioOf, portfolioView } from '~server/portfolio'
import { listTransfers, transferViews } from '~server/transfers'

import { seedOf } from './seed'

// What more than one page of the app begins with, each read through the
// same functions as its route.

/** What the customer has in all, and of each asset. */
export const portfolioSeed = (db: Db, customerId: string, now: Date) =>
  seedOf('/api/v1/portfolio', {}, async () =>
    portfolioView(await portfolioOf(db, customerId, now))
  )

/** The latest transfers. */
export const transfersSeed = (db: Db, customerId: string, limit: number) =>
  seedOf('/api/v1/transfers', { params: { query: { limit } } }, async () => {
    const page = await listTransfers(db, customerId, { limit })
    return {
      transfers: await transferViews(db, page.transfers),
      nextCursor: page.nextCursor,
    }
  })

/** The latest orders, or the open ones of one share. */
export const ordersSeed = (
  db: Db,
  customerId: string,
  asked: { limit: number; group?: 'open'; symbol?: InstrumentSymbol }
) =>
  seedOf('/api/v1/orders', { params: { query: asked } }, async () => {
    const page = await listCustomerOrders(db, { customerId, ...asked })
    return {
      orders: page.orders.map(orderView),
      nextCursor: page.next && encodeOrderCursor(page.next),
    }
  })

/** The latest conversions. */
export const conversionsSeed = (db: Db, customerId: string, limit: number) =>
  seedOf('/api/v1/conversions', { params: { query: { limit } } }, async () => {
    const page = await listCustomerConversions(db, { customerId, limit })
    return {
      conversions: page.conversions.map(conversionView),
      nextCursor: page.next && encodeOrderCursor(page.next, 'conversions'),
    }
  })
