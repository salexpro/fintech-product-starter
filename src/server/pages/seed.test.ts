import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MARKET_ERROR_CODES } from '~domain/market/quote'
import { OrderRefusedError } from '~server/orders/errors'

import { answered, seededState, seedOf } from './seed'

const paths = async (state: ReturnType<typeof seededState>) =>
  (await state).queries.map(({ queryKey }) => queryKey[1])

const none = { transfers: [], nextCursor: null }
const log = vi.spyOn(console, 'error')

beforeEach(() => {
  log.mockReset()
  log.mockImplementation(() => {})
})
afterEach(() => log.mockReset())

describe('the seeds of a page', () => {
  it('hold what was read, whether it was there already or is on its way', async () => {
    const state = seededState([
      answered('/api/v1/funding-sources', {}, { fundingSources: [] }),
      seedOf('/api/v1/transfers', {}, async () => none),
      null,
    ])
    expect(await paths(state)).toEqual([
      '/api/v1/funding-sources',
      '/api/v1/transfers',
    ])
    expect((await state).queries[1].state.data).toEqual(none)
  })

  it('leave out the one that cannot be read, and write down why', async () => {
    const state = seededState([
      seedOf('/api/v1/orders', {}, () => {
        throw new Error('Failed query', { cause: new Error('no such table') })
      }),
      seedOf('/api/v1/transfers', {}, async () => none),
    ])
    expect(await paths(state)).toEqual(['/api/v1/transfers'])
    expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({
      event: 'page.seed.failed',
      path: '/api/v1/orders',
      error: expect.stringContaining('no such table'),
    })
  })

  it('leave out a price there is none of, which is no fault', async () => {
    const state = seededState([
      seedOf('/api/v1/instruments', {}, async () => {
        throw new OrderRefusedError(
          MARKET_ERROR_CODES.price_unavailable,
          'No price'
        )
      }),
    ])
    expect(await paths(state)).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })
})
