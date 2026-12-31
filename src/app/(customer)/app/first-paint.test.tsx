import { hashKey } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { transfersQueryKey } from '~components/transfers/transfer-queries'
import { ordersListQueryOptions } from '~components/trade/queries'

// The two long lists of the app come with their first page. Their keys are
// their own, and each keeps its pages one after the other (useInfiniteQuery),
// so the page has to hand them over in just that shape.

interface Asked {
  path: string
  asked: object
  queryKey: readonly unknown[]
  data: unknown
}

const brought = vi.hoisted(() => [] as unknown[])

// A page brings the code of its routes along, which takes a while to load the
// first time on a busy machine
vi.setConfig({ testTimeout: 30_000 })

vi.mock('~server/pages/ask', async (original) => ({
  ...(await original<typeof import('~server/pages/ask')>()),
  asks: async (
    _route: unknown,
    path: string,
    asked: object,
    as: (page: object) => object
  ) => {
    brought.push({ path, asked, ...as({ nextCursor: null }) })
    return null
  },
}))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: { user: { id: 'user_1', name: 'Jordan Lee' } },
    permissions: [],
  }),
}))
vi.mock('~server/pages/customer', () => ({
  getPageCustomer: async () => ({ id: 'customer_1' }),
}))

beforeEach(() => {
  brought.length = 0
})

const firstPage = { pages: [{ nextCursor: null }], pageParams: [null] }

describe('the first paint of the long lists', () => {
  it('has the first page of the transfers', async () => {
    await (await import('./transfers/page')).default()
    expect(brought as Asked[]).toEqual([
      {
        path: '/api/v1/transfers',
        // As many as the list asks for: with fewer, "Show more" would skip some
        asked: { params: { query: { limit: 20 } } },
        queryKey: transfersQueryKey,
        data: firstPage,
      },
    ])
  })

  it('has the first page of all orders, which is how the list opens', async () => {
    await (await import('./orders/page')).default()
    const [orders] = brought as Asked[]
    expect(brought).toHaveLength(1)
    expect(orders).toMatchObject({
      path: '/api/v1/orders',
      asked: { params: { query: {} } },
      data: firstPage,
    })
    expect(hashKey(orders.queryKey)).toBe(
      hashKey(ordersListQueryOptions('all').queryKey)
    )
  })
})
