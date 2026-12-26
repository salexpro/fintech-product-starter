import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { listOpsCustomers } from '~server/customers/ops-read'
import { listAlerts } from '~server/alerts/ops'
import { getAuthAdapter } from '~server/auth'
import { listCustomerConversions } from '~server/conversions/store'
import { listApiKeys, listWebhookEndpoints } from '~server/integrations/ops'
import { listPartnerTransfers } from '~server/integrations/partner'
import { listCustomerOrders } from '~server/orders/store'
import { listOpsTransfers } from '~server/transfers/ops-read'
import { listTransfers } from '~server/transfers/read'
import { listTravelRule } from '~server/travel-rule/ops'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import type { Db } from './client'
import * as schema from './schema'

let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
})
afterAll(() => t.close())

/**
 * How Postgres would run the first page of a list. With sorting and reading a
 * whole table made dear it does neither, when it has another way.
 */
async function planOf(list: (db: Db) => Promise<unknown>): Promise<string> {
  const sent: { query: string; params: unknown[] }[] = []
  const logger = {
    logQuery: (query: string, params: unknown[]) =>
      void sent.push({ query, params }),
  }
  await list(drizzle(t.pool, { schema, logger }))
  const { query, params } = sent.find(({ query: text }) =>
    text.includes('order by')
  )!
  const client = await t.pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SET LOCAL enable_seqscan = off')
    await client.query('SET LOCAL enable_bitmapscan = off')
    await client.query('SET LOCAL enable_sort = off')
    const { rows } = await client.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN (COSTS OFF) ${query}`,
      params
    )
    return rows.map((row) => row['QUERY PLAN']).join('\n')
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
}

const NOBODY = '00000000-0000-4000-8000-000000000000'
const limit = 25
const ops = {
  limit,
  viewer: { id: NOBODY, permissions: [] },
  auth: getAuthAdapter(),
  now: new Date(),
}

describe('a list that begins with the newest', () => {
  it.each<[string, string, (db: Db) => Promise<unknown>]>([
    [
      'every customer',
      'customers_created_idx',
      (db) =>
        listOpsCustomers(db, {
          cursor: null,
          limit,
          viewerId: NOBODY,
          auth: getAuthAdapter(),
        }),
    ],
    [
      'every transfer',
      'transfers_created_idx',
      (db) =>
        listOpsTransfers(db, {
          filters: {},
          cursor: null,
          limit,
          viewerId: NOBODY,
        }),
    ],
    [
      'the transfers of a partner',
      'transfers_created_idx',
      (db) => listPartnerTransfers(db, { limit }),
    ],
    [
      'the transfers of a customer',
      'transfers_customer_idx',
      (db) => listTransfers(db, NOBODY, { limit }),
    ],
    [
      'the orders of a customer',
      'orders_customer_created_idx',
      (db) => listCustomerOrders(db, { customerId: NOBODY, limit }),
    ],
    [
      'the conversions of a customer',
      'conversions_customer_created_idx',
      (db) => listCustomerConversions(db, { customerId: NOBODY, limit }),
    ],
    [
      'the Travel Rule records',
      'travel_rule_records_created_idx',
      (db) =>
        listTravelRule(db, {
          filter: 'all',
          limit,
          viewerId: NOBODY,
          mayDecide: false,
        }),
    ],
    ['API keys', 'api_keys_created_idx', (db) => listApiKeys(db, ops)],
    [
      'webhook endpoints',
      'webhook_endpoints_created_idx',
      (db) => listWebhookEndpoints(db, ops),
    ],
    [
      'the past alerts',
      'alerts_closed_idx',
      (db) => listAlerts(db, { ...ops, view: 'past' }),
    ],
  ])('reads %s from the index, and sorts nothing', async (_, index, list) => {
    const plan = await planOf(list)
    expect(plan).toContain(index)
    expect(plan).not.toContain('Sort')
  })

  it('would sort them all with desc(), which has the empty ones first', async () => {
    const plan = await planOf((db) =>
      db
        .select()
        .from(schema.transfers)
        .orderBy(sql`${schema.transfers.createdAt} desc`)
        .limit(limit)
    )
    expect(plan).toContain('Sort')
  })
})
