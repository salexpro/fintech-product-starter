import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { customerListQueryOptions } from '~components/ops/customers/customers-query'
import { forgetOldPages, knowTab } from '~lib/after-write'

import { createApiClient } from './client'
import { errorMessage } from './errors'

const tab = { dropPages: vi.fn(), markOld: vi.fn(), askAgain: vi.fn() }
const answer = vi.fn<(request: Request) => Promise<Response>>()
const api = createApiClient({
  baseUrl: 'http://localhost',
  fetch: answer,
  refresh: async () => false,
})

const deposit = () =>
  api.POST('/api/v1/deposits', {
    params: { header: { 'Idempotency-Key': 'k' } },
    body: { amount: '20.00', fundingSourceId: 'f' },
  })
const problem = (status: number) =>
  Response.json({ status, code: 'NO', title: 'No' }, { status })

/** Whether the next page would be read again. */
function dropsOldPages() {
  tab.dropPages.mockClear()
  forgetOldPages()
  return tab.dropPages.mock.calls.length === 1
}

let done: () => void
beforeEach(() => {
  forgetOldPages()
  done = knowTab(tab)
  tab.askAgain.mockClear()
  tab.markOld.mockClear()
  answer.mockReset()
})
afterEach(() => done())

describe('what the client says after a write', () => {
  it('nothing after a read', async () => {
    answer.mockResolvedValue(Response.json({ transfers: [], nextCursor: null }))
    await api.GET('/api/v1/transfers')
    expect(dropsOldPages()).toBe(false)
  })

  it('that pages from before it are old, whoever sent it', async () => {
    answer.mockResolvedValue(Response.json({ transfer: {} }, { status: 201 }))
    await deposit()
    expect(dropsOldPages()).toBe(true)
    expect(tab.markOld).toHaveBeenCalled()
    // What is on screen is the business of the form that sent it
    expect(tab.askAgain).not.toHaveBeenCalled()
  })

  it('the same for a page that was read while it was on its way', async () => {
    let arrive!: (response: Response) => void
    answer.mockReturnValue(new Promise((resolve) => (arrive = resolve)))
    const sent = deposit()
    await vi.waitFor(() => expect(answer).toHaveBeenCalled())
    expect(dropsOldPages()).toBe(true)
    arrive(Response.json({ transfer: {} }, { status: 201 }))
    await sent
    expect(dropsOldPages()).toBe(true)
  })

  it.each([
    ['no answer comes', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the server broke', () => Promise.resolve(problem(503))],
  ])(
    'that nobody knows whether it happened when %s, so the screen asks again',
    async (_, outcome) => {
      answer.mockImplementation(outcome)
      await expect(deposit()).rejects.toThrow()
      expect(tab.askAgain).toHaveBeenCalledOnce()
      expect(dropsOldPages()).toBe(true)
    }
  )

  it.each([
    ['no answer comes', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'a gateway stops waiting',
      () => Promise.resolve(new Response('Timeout', { status: 504 })),
    ],
  ])(
    'to the person that a payment may have gone through, when %s',
    async (_, outcome) => {
      answer.mockImplementation(outcome)
      const words = async (sent: Promise<unknown>) =>
        errorMessage(await sent.catch((error: unknown) => error))
      expect(await words(deposit())).toBe(
        'We got no answer. It may have gone through, so check your list before you try again.'
      )
      // Of a read there is nothing to check
      expect(await words(api.GET('/api/v1/transfers'))).not.toMatch(/may have/)
      // Nor of a code: the payment it is for has not been sent
      expect(
        await words(
          api.POST('/api/v1/step-up/verify', {
            body: {
              scope: 'withdrawal:create',
              method: 'totp',
              code: '123456',
            },
          })
        )
      ).not.toMatch(/may have/)
    }
  )

  it('what the API itself says of a failure, as it says it', async () => {
    answer.mockResolvedValue(
      Response.json(
        { status: 503, code: 'NO', title: 'No', detail: 'Try again shortly.' },
        { status: 503 }
      )
    )
    await expect(deposit()).rejects.toThrow('Try again shortly.')
  })

  it('no such thing when it was refused', async () => {
    answer.mockResolvedValue(problem(422))
    await expect(deposit()).rejects.toThrow()
    expect(tab.askAgain).not.toHaveBeenCalled()
  })

  it('nothing after a search, which is a read that is sent as a POST', async () => {
    const search = () =>
      api.POST('/api/ops/v1/customers/search', { body: { search: 'Jordan' } })
    answer.mockResolvedValue(Response.json({ customers: [] }))
    await search()
    answer.mockResolvedValue(problem(503))
    await expect(search()).rejects.toThrow()
    expect(tab.askAgain).not.toHaveBeenCalled()
    expect(dropsOldPages()).toBe(false)
  })

  it('and so a search that fails is not sent again and again', async () => {
    // As it is in the tab: a lost write asks for all that is on screen
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const over = knowTab({
      ...tab,
      askAgain: () => void client.invalidateQueries(),
    })
    let times = 0
    const sent = async () => {
      times += 1
      // An end, should it go round and round
      return times > 20 ? new Promise<Response>(() => {}) : problem(503)
    }
    vi.stubGlobal('fetch', sent)
    const { queryKey, queryFn } = customerListQueryOptions({
      status: null,
      search: 'Jordan',
      cursor: null,
    })
    // Rows from before are there, as when somebody comes back to the tab
    client.setQueryData(queryKey, {
      customers: [],
      nextCursor: null,
      truncated: false,
    })
    const list = new QueryObserver(client, { queryKey, queryFn })
    const leave = list.subscribe(() => {})
    await client.invalidateQueries()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(times).toBeGreaterThan(0)
    expect(times).toBeLessThanOrEqual(2)
    leave()
    over()
    vi.unstubAllGlobals()
  })
})
