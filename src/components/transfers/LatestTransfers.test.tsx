import { QueryClient } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LatestTransfers } from './LatestTransfers'
import { json, problem, renderWith, transfer } from './test-helpers'
import type { ApiTransfer } from './transfer-queries'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)
beforeEach(() => {
  fetchMock.mockReset()
})

const answer = (transfers: ApiTransfer[]) =>
  fetchMock.mockImplementation(async () =>
    json({ transfers, nextCursor: null })
  )
const show = () =>
  renderWith(
    <LatestTransfers />,
    new QueryClient({ defaultOptions: { queries: { retry: false } } })
  )

const done = { state: 'completed', final: true } as const

describe('LatestTransfers', () => {
  it('has the last three beside a form, with the way to all of them', async () => {
    answer([1, 2, 3, 4, 5].map((n) => transfer({ ...done, id: `t${n}` })))
    show()
    expect(await screen.findAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('link', { name: 'All transfers' })).toHaveAttribute(
      'href',
      '/app/transfers'
    )
  })

  it('is not there before the first one', async () => {
    answer([])
    show()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('says so when it did not load, instead of looking like none', async () => {
    fetchMock.mockImplementation(async () =>
      problem(503, 'SERVICE_UNAVAILABLE')
    )
    show()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This did not load.'
    )
    expect(
      screen.getByRole('heading', { name: 'Latest transfers' })
    ).toBeVisible()
    answer([transfer(done)])
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('listitem')).toBeVisible()
  })
})
