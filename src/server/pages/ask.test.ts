import { beforeEach, describe, expect, it, vi } from 'vitest'

import { setRouteRuntime } from '~server/http/runtime'
import { kickBackgroundWork } from '~server/work/kick'

import { asks, firstPage } from './ask'

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ cookie: 'session=of-this-person' }),
}))

const route =
  vi.fn<
    (
      request: Request,
      context: { params: Promise<Record<string, unknown>> }
    ) => Promise<Response>
  >()
const log = vi.spyOn(console, 'error')

const PATH = '/api/ops/v1/transfers/{transferId}'
const asked = { params: { path: { transferId: 'a/b' } } }

beforeEach(() => {
  route.mockReset()
  log.mockReset()
  log.mockImplementation(() => {})
})

describe('what a page asks the API', () => {
  it('is asked as the browser would: the same address, for the same person', async () => {
    route.mockResolvedValue(Response.json({ transfers: [], nextCursor: null }))
    const query = { params: { query: { state: 'parked', limit: 25 } } }
    const seed = await asks(route, '/api/ops/v1/transfers', query)
    expect(seed).toEqual({
      // As the typed client keeps it, so the list finds it
      queryKey: ['get', '/api/ops/v1/transfers', query],
      data: { transfers: [], nextCursor: null },
    })
    const [request] = route.mock.calls[0]
    const url = new URL(request.url)
    expect(url.pathname + url.search).toBe(
      '/api/ops/v1/transfers?state=parked&limit=25'
    )
    expect(request.method).toBe('GET')
    expect(request.headers.get('cookie')).toBe('session=of-this-person')
  })

  it('starts no background work, since the page may only be read ahead', async () => {
    setRouteRuntime({ databaseConfigured: true, db: {} as never })
    const schedule = vi.fn()
    route.mockImplementation(async () => {
      // As the routes do for a payment that is on its way
      kickBackgroundWork({ schedule })
      return Response.json({})
    })
    await asks(route, PATH, asked)
    expect(route).toHaveBeenCalledOnce()
    expect(schedule).not.toHaveBeenCalled()

    // The browser's own request still does
    expect(kickBackgroundWork({ schedule })).toBe(true)
    setRouteRuntime(undefined)
  })

  it('has the parameters of the path in the address and in the context', async () => {
    route.mockResolvedValue(Response.json({}))
    await asks(route, PATH, asked)
    const [request, context] = route.mock.calls[0]
    expect(new URL(request.url).pathname).toBe('/api/ops/v1/transfers/a%2Fb')
    expect(await context.params).toEqual({ transferId: 'a/b' })
  })

  it.each([401, 403, 404, 422, 429])(
    'is left out when the route answers %d, which is no fault',
    async (status) => {
      route.mockResolvedValue(Response.json({}, { status }))
      expect(await asks(route, PATH, asked)).toBeNull()
      expect(log).not.toHaveBeenCalled()
    }
  )

  it('is left out and written down when the route fails', async () => {
    route.mockResolvedValue(Response.json({}, { status: 503 }))
    expect(await asks(route, PATH, asked)).toBeNull()
    expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({
      event: 'page.seed.failed',
      path: PATH,
    })
  })

  it('can be kept as the first page of a list that grows', async () => {
    const page = { transfers: [], nextCursor: null }
    route.mockResolvedValue(Response.json(page))
    expect(
      await asks(
        route,
        '/api/v1/transfers',
        { params: { query: { limit: 20 } } },
        firstPage(['transfers', 'list'])
      )
    ).toEqual({
      queryKey: ['transfers', 'list'],
      data: { pages: [page], pageParams: [null] },
    })
  })
})
