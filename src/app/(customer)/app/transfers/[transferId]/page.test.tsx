import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { transfer as transferView } from '~components/transfers/test-helpers'

const state = vi.hoisted(() => ({ detail: null as unknown }))
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: { user: { id: 'user_1' } },
  }),
}))
vi.mock('~server/pages/customer', () => ({
  getPageCustomer: async () => ({ id: 'cust_1' }),
}))
vi.mock('~server/transfers', () => ({
  transferDetail: async () => state.detail,
}))
vi.mock('~server/transfers/arrival', () => ({ usualSeconds: () => 30 }))
vi.mock('~server/db/client', () => ({ getDb: () => ({}) }))

import TransferPage from './page'

const ID = transferView().id

const page = (transferId: string) =>
  TransferPage({ params: Promise.resolve({ transferId }) } as never)
const show = async () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      {(await page(ID)) as ReactElement}
    </QueryClientProvider>
  )

/** A transfer as the server reads it, with the view of it the API sends. */
const found = (
  transfer: { kind: string; rail: string; asset: string; amount: bigint },
  view: Parameters<typeof transferView>[0] = {}
) => ({ transfer, view: transferView(view), timeline: [] })

beforeEach(() => {
  state.detail = null
  fetchMock.mockReset()
})

describe('the page of one transfer', () => {
  it('says in its title what it is and how much', async () => {
    state.detail = found(
      { kind: 'deposit', rail: 'bank', asset: 'USD', amount: 24_50n },
      { amount: '24.50' }
    )
    await show()
    expect(
      screen.getByRole('heading', { level: 1, name: 'Deposit of $24.50' })
    ).toBeVisible()
    expect(screen.getByText('Should arrive')).toBeVisible()
  })

  it('names the unit of what is not dollars', async () => {
    state.detail = found(
      {
        kind: 'withdrawal',
        rail: 'chain',
        asset: 'ACUSD',
        amount: 25_500000n,
      },
      { kind: 'withdrawal', rail: 'chain' }
    )
    await show()
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /^Withdrawal of 25\.50 ACUSD$/,
      })
    ).toBeVisible()
  })

  it('is there from the first paint, without asking the API', async () => {
    state.detail = found(
      { kind: 'deposit', rail: 'bank', asset: 'USD', amount: 25_00n },
      { state: 'completed', final: true }
    )
    await show()
    expect(screen.getByText('Completed')).toBeVisible()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not exist for an id that is none', async () => {
    await expect(page('not-an-id')).rejects.toThrow(
      'NEXT_HTTP_ERROR_FALLBACK;404'
    )
  })
})
