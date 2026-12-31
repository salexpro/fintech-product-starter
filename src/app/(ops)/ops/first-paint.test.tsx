import {
  hashKey,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PERMISSIONS } from '~domain/authz/permissions'
import type { Me } from '~lib/api/types'
import { fakeBrowser } from '~test/support/fake-navigation'

// A page of the console comes with what its parts ask the API first. That
// is only of use under the key they ask with: with another one the page
// would come, ask again, and show a placeholder in the meantime. And it is
// only true if it is the answer to the same question. So here every page
// there is gets drawn, and what its parts ask is held next to what it brought.

interface Brought {
  queryKey: readonly unknown[]
  /** The address that is asked, with its query. */
  address: string
  /** The path of the route that answers. */
  answeredBy: string
}

const seeds = vi.hoisted(() => [] as unknown[])

// A page brings the code of its routes along, which takes a while to load the
// first time on a busy machine
vi.setConfig({ testTimeout: 30_000 })

vi.mock('~server/pages/ask', async () => {
  const { ROUTE_CONTRACT } = await import('~server/http/define-route')
  return {
    asks: async (
      route: Record<symbol, { path: string }>,
      path: string,
      params: { params?: { path?: object; query?: object } } = {},
      as?: (answer: object) => { queryKey: readonly unknown[] }
    ) => {
      seeds.push({
        queryKey: as ? as({}).queryKey : ['get', path, params],
        address: addressOf(path, params),
        answeredBy: route[ROUTE_CONTRACT].path,
      })
      return null
    },
  }
})
// Its parts without what the page brought, so that they ask for it
vi.mock('~components/ops/OpsData', () => ({
  OpsData: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: { user: { id: 'user_1', name: 'Morgan Diaz' } },
    permissions: PERMISSIONS,
  }),
}))
vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

import { AppProviders } from '~components/providers/AppProviders'

/** An address as both sides ask it: the parameters in place, the query sorted. */
function addressOf(
  path: string,
  { params = {} }: { params?: { path?: object; query?: object } }
): string {
  const given = new Map(Object.entries(params.path ?? {}))
  const query = new URLSearchParams(
    Object.entries(params.query ?? {}).map(([name, value]) => [
      name,
      String(value),
    ])
  )
  query.sort()
  const filled = path.replace(/\{(\w+)\}/g, (_, name: string) =>
    String(given.get(name))
  )
  return query.size > 0 ? `${filled}?${query}` : filled
}

const ID = '5e1c7a90-2b44-4c1d-8e6f-000000000001'
const HERE = join(process.cwd(), 'src/app/(ops)/ops')

/** Every page of the console, by its address. */
const pages = readdirSync(HERE, { recursive: true, encoding: 'utf8' })
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  .map((file) => {
    const folder = file.replace(/\/?page\.tsx$/, '')
    const params = [...folder.matchAll(/\[(\w+)\]/g)].map(([, name]) => name)
    return {
      address: `/ops/${folder}`.replace(/\/$/, ''),
      file,
      // The audit log counts its entries
      params: Object.fromEntries(
        params.map((name) => [name, name === 'auditId' ? '12' : ID])
      ),
    }
  })

/** What is left to the browser, and why (docs/adr/0028). */
const LEFT_TO_THE_BROWSER: Record<string, string[]> = {
  // The API writes down who looked at a customer
  '/ops/customers/[customerId]': [`/api/ops/v1/customers/${ID}`],
  // It reads every entry
  '/ops/ledger': ['/api/ops/v1/ledger/health'],
}

/** What a part asks only when another answer is there, so not in here. */
const ASKED_LATER: Record<string, string[]> = {
  '/ops/integrations/webhooks/[endpointId]': [
    `/api/ops/v1/webhooks/${ID}/deliveries`,
  ],
}

const me = {
  user: {
    id: 'user_1',
    name: 'Morgan Diaz',
    email: 'morgan@example.org',
    twoFactorEnabled: true,
  },
  roles: ['ops_admin'],
  permissions: [...PERMISSIONS],
} as unknown as Me

const fetched = vi.fn<(request: Request) => Promise<Response>>()

beforeEach(() => {
  seeds.length = 0
  fetched.mockReset()
  // Nothing is answered: only what is asked first counts
  fetched.mockImplementation(() => new Promise(() => {}))
  vi.stubGlobal('fetch', fetched)
})
afterEach(() => {
  fakeBrowser.restore()
  vi.unstubAllGlobals()
})

/** Draws a page and says what it brought and what its parts ask. */
async function open({ address, file, params }: (typeof pages)[number]) {
  fakeBrowser.reset(address)
  const { default: Page } = (await import(
    /* @vite-ignore */ pathToFileURL(join(HERE, file)).href
  )) as { default: (props: object) => Promise<ReactNode> }
  const page = await Page({ params: Promise.resolve(params) })

  let client: QueryClient | undefined
  function Look() {
    client = useQueryClient()
    return null
  }
  await act(async () => {
    render(
      <AppProviders me={me}>
        <Look />
        {page}
      </AppProviders>
    )
  })
  const waiting = client!
    .getQueryCache()
    .getAll()
    .filter((query) => query.state.fetchStatus === 'fetching')
  return {
    brought: seeds as Brought[],
    keys: waiting.map((query) => hashKey(query.queryKey)),
    addresses: fetched.mock.calls.map(([request]) => {
      const url = new URL(request.url)
      url.searchParams.sort()
      return url.pathname + url.search
    }),
  }
}

const sorted = (list: string[]) => [...new Set(list)].sort()

describe('the first paint of the console', () => {
  it.each(pages)('$address brings what its parts ask first', async (page) => {
    const { brought, keys, addresses } = await open(page)
    const left = LEFT_TO_THE_BROWSER[page.address] ?? []
    const later = ASKED_LATER[page.address] ?? []

    // The same questions, but for those it leaves to the browser
    expect(sorted([...brought.map((one) => one.address), ...left])).toEqual(
      sorted([...addresses, ...later])
    )
    // And under the keys they are looked for
    const first = brought.filter((one) => !later.includes(one.address))
    for (const { queryKey } of first) expect(keys).toContain(hashKey(queryKey))
    expect(keys).toHaveLength(first.length + left.length)
    // The route it hands over is the one of the address
    for (const { address, answeredBy } of brought) {
      expect(address.split('?')[0]).toMatch(
        new RegExp(`^${answeredBy.replace(/\{\w+\}/g, '[^/]+')}$`)
      )
    }
  })

  it('brings nothing for a customer, since the API writes down who looked', async () => {
    const page = pages.find((one) => one.address.includes('[customerId]'))
    expect((await open(page!)).brought).toEqual([])
  })
})
