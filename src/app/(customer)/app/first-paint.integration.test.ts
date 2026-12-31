import { hashKey, type DehydratedState } from '@tanstack/react-query'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  latestConversionsQueryOptions,
  latestOrdersQueryOptions,
  latestTransfersQueryOptions,
} from '~components/activity/activity-queries'
import { LATEST } from '~components/activity/latest'
import { capabilitiesQueryOptions } from '~components/auth/use-capabilities'
import { balancesQueryOptions } from '~components/balances/balances-query'
import {
  portfolioHistoryQueryOptions,
  portfolioQueryOptions,
  type ApiPortfolio,
  type ApiPortfolioHistory,
} from '~components/balances/portfolio-queries'
import { FIRST_RANGE as TOTAL_RANGE } from '~components/balances/total-chart'
import {
  conversionQueryOptions,
  conversionsListQueryKey,
  conversionsListQueryOptions,
} from '~components/convert/queries'
import {
  instrumentsQueryOptions,
  openOrdersQueryOptions,
  priceHistoryQueryOptions,
  quoteQueryOptions,
} from '~components/trade/queries'
import {
  FIRST_RANGE as PRICE_RANGE,
  OPEN_ORDERS,
} from '~components/trade/share-chart'
import { fundingSourcesQueryOptions } from '~components/transfers/transfer-queries'
import { capabilitiesOf } from '~server/eligibility'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { formState } from '~server/pages/forms'
import { homeState } from '~server/pages/home'
import { shareState } from '~server/pages/share'
import { tradeState } from '~server/pages/trade'
import {
  createTestAuth,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer, fundTestShares } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { placeTestOrder, submitTestConversion } from '~test/setup/test-orders'
import { parkedTestDeposit } from '~test/setup/test-transfer'
import { signedIn, type Caller } from '~test/support/route-caller'

import { GET as balances } from '../../api/v1/balances/route'
import { GET as oneConversion } from '../../api/v1/conversions/[conversionId]/route'
import { GET as conversions } from '../../api/v1/conversions/route'
import { GET as fundingSources } from '../../api/v1/funding-sources/route'
import { GET as priceHistory } from '../../api/v1/instruments/[symbol]/history/route'
import { GET as quote } from '../../api/v1/instruments/[symbol]/quote/route'
import { GET as instruments } from '../../api/v1/instruments/route'
import { GET as capabilities } from '../../api/v1/me/capabilities/route'
import { GET as orders } from '../../api/v1/orders/route'
import { GET as portfolioHistory } from '../../api/v1/portfolio/history/route'
import { GET as portfolio } from '../../api/v1/portfolio/route'
import { GET as transfers } from '../../api/v1/transfers/route'

// A page of the app is drawn on the server with what its parts ask for
// first. That is only safe while it is word for word what the API says,
// and only of use while it is under the key the part asks with: with
// another key the page would draw, forget, and load again.

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const routes: Record<string, Handler> = {
  '/api/v1/balances': balances,
  '/api/v1/conversions': conversions,
  '/api/v1/conversions/{conversionId}': oneConversion,
  '/api/v1/funding-sources': fundingSources,
  '/api/v1/instruments': instruments,
  '/api/v1/instruments/{symbol}/history': priceHistory,
  '/api/v1/instruments/{symbol}/quote': quote,
  '/api/v1/me/capabilities': capabilities,
  '/api/v1/orders': orders,
  '/api/v1/portfolio': portfolio,
  '/api/v1/portfolio/history': portfolioHistory,
  '/api/v1/transfers': transfers,
}

// The ledger dates its journals itself, so the pages are drawn a moment
// after the last of them, and not at a time of the test's choice
let now = new Date()

let t: TestDb
let testAuth: TestAuth
let who: Caller
let customerId: string
let conversionId: string

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
    now: () => now,
  })
  who = await signedIn(t, testAuth, ['customer'])
  customerId = (await createTestCustomer(t, { userId: who.id })).id
  await fundTestShares(t, customerId, 3_000000n)
  // Two of each, so a list of one has a next page
  for (let made = 0; made < 2; made += 1) {
    await parkedTestDeposit(t, { customerId, now })
    await placeTestOrder(t, { customerId, now, stuck: false })
    const converted = { customerId, now, stuck: false }
    conversionId = (await submitTestConversion(t, converted)).id
  }
  now = new Date(Date.now() + 1000)
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

/** Asks the route what a query of the page asks, as the browser would. */
async function ask(queryKey: readonly unknown[]) {
  const [, path, { params = {} }] = queryKey as [
    'get',
    string,
    { params?: { path?: Record<string, string>; query?: object } },
  ]
  const url = new URL(
    path.replace(/\{(\w+)\}/g, (_, name: string) => params.path![name]),
    TEST_ORIGIN
  )
  for (const [name, value] of Object.entries(params.query ?? {})) {
    url.searchParams.set(name, String(value))
  }
  const response = await routes[path](
    new Request(url, { headers: { cookie: who.cookie } }),
    { params: Promise.resolve(params.path ?? {}) }
  )
  return { status: response.status, body: await response.json() }
}

/** What the customer may do, as the pages with a form ask for it. */
const may = () =>
  capabilitiesOf(t.db, {
    user: { id: who.id, twoFactorEnabled: true },
  } as Parameters<typeof capabilitiesOf>[1])

interface Page {
  /** The page as it is drawn, or with lists of `latest`. */
  read: (latest?: number) => Promise<DehydratedState>
  /** What the parts of the page ask for on mount. */
  asks: () => { queryKey: readonly unknown[] }[]
}

const pages: Record<string, Page> = {
  home: {
    read: (latest = LATEST) =>
      homeState(t.db, customerId, { range: TOTAL_RANGE, latest, now }),
    asks: () => [
      portfolioQueryOptions,
      portfolioHistoryQueryOptions(TOTAL_RANGE),
      latestTransfersQueryOptions,
      latestOrdersQueryOptions,
      latestConversionsQueryOptions,
    ],
  },
  trade: {
    read: (latest = LATEST) =>
      tradeState(t.db, customerId, { range: PRICE_RANGE, latest, now }),
    asks: () => [
      portfolioQueryOptions,
      latestOrdersQueryOptions,
      instrumentsQueryOptions,
      priceHistoryQueryOptions('ACME', PRICE_RANGE),
      priceHistoryQueryOptions('NOVA', PRICE_RANGE),
      priceHistoryQueryOptions('ORBT', PRICE_RANGE),
    ],
  },
  'one share': {
    read: (openOrders = OPEN_ORDERS) =>
      shareState(t.db, customerId, {
        symbol: 'NOVA',
        range: PRICE_RANGE,
        openOrders,
        may: may(),
        now,
      }),
    asks: () => [
      quoteQueryOptions('NOVA'),
      priceHistoryQueryOptions('NOVA', PRICE_RANGE),
      portfolioQueryOptions,
      openOrdersQueryOptions('NOVA'),
      balancesQueryOptions,
      capabilitiesQueryOptions,
    ],
  },
  'the forms': {
    read: (latest = LATEST) =>
      formState(t.db, customerId, { latest, may: may() }),
    asks: () => [
      balancesQueryOptions,
      capabilitiesQueryOptions,
      fundingSourcesQueryOptions,
      latestTransfersQueryOptions,
      conversionsListQueryOptions,
    ],
  },
  'one conversion': {
    read: (latest = LATEST) =>
      formState(t.db, customerId, { latest, conversionId, may: may() }),
    asks: () => [
      conversionQueryOptions(conversionId),
      balancesQueryOptions,
      capabilitiesQueryOptions,
      fundingSourcesQueryOptions,
      latestTransfersQueryOptions,
      conversionsListQueryOptions,
    ],
  },
}

/** The question a query stands for, and its answer among what it keeps. */
function answerIn(
  { queryKey, state }: DehydratedState['queries'][number],
  latest = LATEST
): { asked: readonly unknown[]; answer: unknown } {
  if (hashKey(queryKey) !== hashKey(conversionsListQueryKey)) {
    return { asked: queryKey, answer: state.data }
  }
  // A list that grows is kept as its pages, and the page brings the first
  const { pages: kept } = state.data as { pages: unknown[] }
  expect(kept).toHaveLength(1)
  const params = { query: { limit: latest } }
  return { asked: ['get', '/api/v1/conversions', { params }], answer: kept[0] }
}

describe.each(Object.entries(pages))('the first paint of %s', (_, page) => {
  it('is what its parts ask for, under their own keys', async () => {
    const { queries } = await page.read()
    expect(queries.map(({ queryHash }) => queryHash).sort()).toEqual(
      page
        .asks()
        .map(({ queryKey }) => hashKey(queryKey))
        .sort()
    )
  })

  it.each([
    ['as it is drawn', undefined],
    ['with lists of one, which have a next page', 1],
  ])('says word for word what the API answers, %s', async (_, latest) => {
    for (const query of (await page.read(latest)).queries) {
      const { asked, answer } = answerIn(query, latest)
      expect(await ask(asked), String(asked[1])).toEqual({
        status: 200,
        body: answer,
      })
    }
  })
})

describe('the home page', () => {
  it('has a past that ends in the moment of the total, and at it', async () => {
    const { queries } = await pages.home.read()
    const answerTo = (path: string) =>
      queries.find(({ queryKey }) => queryKey[1] === path)!.state.data
    const total = answerTo('/api/v1/portfolio') as ApiPortfolio
    const past = answerTo('/api/v1/portfolio/history') as ApiPortfolioHistory
    // Else the card takes the line for one from before a movement, and
    // asks for it again on every visit (usePortfolioHistory)
    expect(past.points.at(-1)).toEqual({ at: total.asOf, total: total.total })
  })
})

describe('a page of somebody else', () => {
  it('has nothing of this customer, not even where it is asked for by its id', async () => {
    const other = await createTestCustomer(t)
    const { queries } = await formState(t.db, other.id, {
      latest: LATEST,
      conversionId,
      may: may(),
    })
    const paths = queries.map(({ queryKey }) => queryKey[1])
    expect(paths).not.toContain('/api/v1/conversions/{conversionId}')
    expect(JSON.stringify(queries)).not.toContain(conversionId)
  })
})

describe('a page while one of its reads fails', () => {
  it('has all the rest, and leaves what failed to ask for itself', async () => {
    // The customer has something in each list, so nothing is empty by luck
    const whole = await pages.home.read()
    const lengths = whole.queries
      .map(({ state }) => Object.values(state.data as object))
      .flatMap((values) => values.filter(Array.isArray))
      .map((list: unknown[]) => list.length)
    expect(lengths).not.toContain(0)

    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await t.db.execute(sql`ALTER TABLE orders RENAME TO orders_away`)
    try {
      const { queries } = await pages.home.read()
      expect(queries.map(({ queryKey }) => queryKey[1])).toEqual([
        '/api/v1/transfers',
        '/api/v1/conversions',
      ])
      // The total needs the orders too, for the dates of their fills
      const failed = log.mock.calls.map(
        ([line]) =>
          JSON.parse(line as string) as { event: string; path: string }
      )
      expect(failed.map(({ path }) => path).toSorted()).toEqual([
        '/api/v1/orders',
        '/api/v1/portfolio',
        '/api/v1/portfolio/history',
      ])
      expect(failed.every(({ event }) => event === 'page.seed.failed')).toBe(
        true
      )
    } finally {
      await t.db.execute(sql`ALTER TABLE orders_away RENAME TO orders`)
      log.mockRestore()
    }
  })
})
