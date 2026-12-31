import 'server-only'

import type { Capabilities } from '~domain/eligibility/capabilities'
import type { InstrumentSymbol } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { conversionView, listCustomerConversions } from '~server/conversions'
import type { Db } from '~server/db/client'
import { customerBalances } from '~server/ledger/balances'
import {
  encodeOrderCursor,
  listCustomerOrders,
  orderView,
} from '~server/orders'
import { portfolioOf, portfolioView } from '~server/portfolio'
import { transferPageView } from '~server/transfers'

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
    const { views, nextCursor } = await transferPageView(db, customerId, {
      limit,
    })
    return { transfers: views, nextCursor }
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

/** What there is to spend of each asset. */
export const balancesSeed = (db: Db, customerId: string) =>
  seedOf('/api/v1/balances', {}, async () => ({
    balances: (await customerBalances(db, customerId)).map(
      ({ asset, available, pending, locked }) => ({
        asset,
        available: formatDecimal(available, asset.scale),
        pending: formatDecimal(pending, asset.scale),
        locked: formatDecimal(locked, asset.scale),
      })
    ),
  }))

/** What the customer may do, which the page has asked for itself. */
export const capabilitiesSeed = (may: Promise<Capabilities>) =>
  seedOf('/api/v1/me/capabilities', {}, async () => ({
    capabilities: await may,
  }))
