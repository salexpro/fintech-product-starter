import {
  keepPreviousData,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { defineUrlState, useUrlState } from '~lib/url-state'
import { fakeBrowser } from '~test/support/fake-navigation'

import { RecordTable } from './RecordTable'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

interface Page {
  parcels: { id: string }[]
  nextCursor: string | null
}
const PAGES: Record<string, Page> = {
  first: { parcels: [{ id: 'Parcel 1' }], nextCursor: 'second' },
  second: { parcels: [{ id: 'Parcel 2' }], nextCursor: null },
}
const load = vi.fn<(cursor: string | null) => Promise<Page>>()

const filters = defineUrlState({})

function Parcels() {
  const state = useUrlState(filters)
  const query = useQuery({
    queryKey: ['parcels', state.cursor],
    queryFn: () => load(state.cursor),
    placeholderData: keepPreviousData,
  })
  return (
    <RecordTable
      what="parcels"
      caption="Parcels, the latest first"
      query={query}
      rows={query.data?.parcels}
      state={state}
      columns={[{ id: 'id', header: 'Parcel', cell: (row) => row.id }]}
      rowKey={(row) => row.id}
      empty={{ title: 'No parcels' }}
    />
  )
}

function open(search = '') {
  fakeBrowser.reset('/parcels', search)
  load.mockReset()
  load.mockImplementation(async (cursor) => PAGES[cursor ?? 'first'])
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const show = () =>
    render(
      <QueryClientProvider client={client}>
        <Parcels />
      </QueryClientProvider>
    )
  return { client, show }
}
afterEach(() => fakeBrowser.restore())

const table = () => screen.findByRole('table', { name: /^Parcels/ })
const pager = () => screen.getByRole('navigation', { name: 'Pages of parcels' })

describe('RecordTable', () => {
  it('keeps the page before, fainter, until the next one is there, and then gives it focus', async () => {
    let arrive: (page: Page) => void = () => {}
    const { show } = open()
    show()
    expect(await table()).toHaveTextContent('Parcel 1')

    load.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)))
    await userEvent.click(within(pager()).getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(load).toHaveBeenLastCalledWith('second'))
    const state = (await table()).closest('[data-status]')
    expect(state).toHaveTextContent('Parcel 1')
    expect(state).toHaveClass('opacity-60')
    expect(await table()).not.toHaveFocus()
    // A second press asks for nothing: the cursor is still the old one
    const next = within(pager()).getByRole('button', { name: /Next/ })
    await userEvent.click(next)
    expect(load).toHaveBeenCalledTimes(2)
    expect(fakeBrowser.search).toBe('cursor=second')
    expect(fakeBrowser.length).toBe(2)

    await act(async () => arrive(PAGES.second))
    expect(await screen.findByText('Parcel 2')).toBeVisible()
    expect((await table()).closest('[data-status]')).not.toHaveClass(
      'opacity-60'
    )
    expect(await table()).toHaveFocus()
  })

  it('has no pager for a list of one page', async () => {
    const { show } = open()
    load.mockResolvedValue({ ...PAGES.first, nextCursor: null })
    show()
    await table()
    expect(screen.queryByRole('navigation')).toBeNull()
  })

  it('says that the rows did not load, and loads them on request', async () => {
    const { show } = open()
    load.mockRejectedValueOnce(new Error('The line is down'))
    show()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The parcels did not load')
    expect(screen.queryByText('No parcels')).toBeNull()

    await userEvent.click(
      within(alert).getByRole('button', { name: 'Try again' })
    )
    expect(await table()).toHaveTextContent('Parcel 1')
  })

  it('leaves a way to the first page when a link has a cursor that is refused', async () => {
    const { show } = open('cursor=old')
    load.mockRejectedValueOnce(new Error('No such cursor'))
    show()
    await screen.findByRole('alert')
    await userEvent.click(
      within(pager()).getByRole('button', { name: 'First page' })
    )
    expect(await table()).toHaveTextContent('Parcel 1')
  })

  it('keeps the rows when loading them again fails, and says that they are older', async () => {
    const { client, show } = open()
    show()
    await table()
    expect(screen.queryByText(/could not be loaded again/)).toBeNull()

    load.mockRejectedValue(new Error('The line is down'))
    await act(() => client.refetchQueries())
    expect(
      await screen.findByText(
        'The parcels could not be loaded again. These are the ones loaded before.'
      )
    ).toBeVisible()
    expect(await table()).toHaveTextContent('Parcel 1')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
