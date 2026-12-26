import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CUSTOMER_SEARCH_INVALID,
  MIN_NAME_LETTERS,
} from '~domain/customers/search'
import { fakeBrowser } from '~test/support/fake-navigation'
import { rowsOf } from '~test/support/table-rows'

import type { OpsCustomerSummary } from './customers-query'
import { CustomersList } from './CustomersList'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const customer = (
  n: number,
  patch: Partial<OpsCustomerSummary> = {}
): OpsCustomerSummary => ({
  id: `5d0c7a1e-2b3f-4a86-9c57-${String(n).padStart(12, '0')}`,
  kind: 'person',
  status: 'active',
  name: `Customer ${String(n)}`,
  email: `customer.${String(n)}@example.org`,
  verifiedAt: '2025-03-02T09:00:00.000Z',
  createdAt: '2025-03-02T09:00:00.000Z',
  version: 1,
  ...patch,
})

interface Page {
  customers: OpsCustomerSummary[]
  nextCursor: string | null
  truncated: boolean
}
const page = (
  customers: OpsCustomerSummary[],
  rest: Partial<Page> = {}
): Page => ({ customers, nextCursor: null, truncated: false, ...rest })

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

/** What the server answers, by the query of the request or by its body. */
let pages: Record<string, Page>
/** What was asked for. A search is what its body says. */
const sent: string[] = []
const asked = () => [...sent]

beforeEach(() => {
  fakeBrowser.reset('/ops/customers')
  pages = {
    '': page(
      [
        customer(1),
        customer(2, { status: 'restricted', kind: 'business' }),
        customer(3, { name: null, verifiedAt: null }),
      ],
      { nextCursor: 'page-2' }
    ),
    'cursor=page-2': page([customer(4)]),
  }
  sent.length = 0
  fetchMock.mockReset().mockImplementation(async (input) => {
    const { method, url, clone } = input as Request
    const { pathname, search } = new URL(url)
    const query = decodeURIComponent(search.slice(1))
    const what =
      method === 'POST' ? JSON.stringify(await clone.call(input).json()) : query
    // Nothing that was typed is ever in an address
    expect(query).not.toMatch(/search|@/)
    expect(pathname).toBe(
      `/api/ops/v1/customers${method === 'POST' ? '/search' : ''}`
    )
    sent.push(what)
    const found = pages[what]
    return found
      ? json(found)
      : json({ status: 500, code: 'INTERNAL', title: 'No page' }, 500)
  })
})

const show = (
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) => ({
  client,
  ...render(
    <QueryClientProvider client={client}>
      <CustomersList />
    </QueryClientProvider>
  ),
})

const field = () =>
  screen.getByRole('textbox', { name: 'Email, name or customer id' })

describe('CustomersList', () => {
  it('has the newest first, each with how they sign in and where the account stands', async () => {
    show()
    const table = await screen.findByRole('table', {
      name: 'Customers, the newest first',
    })
    expect(rowsOf(table)).toEqual([
      ['Customer', 'Email', 'Kind', 'Status', 'Since'],
      [
        'Customer 1',
        'customer.1@example.org',
        'Person',
        'Active',
        'Mar 2, 2025',
      ],
      [
        'Customer 2',
        'customer.2@example.org',
        'Business',
        'Frozen',
        'Mar 2, 2025',
      ],
      // Somebody without a name goes by their address
      [
        'customer.3@example.org',
        'customer.3@example.org',
        'Person',
        'ActiveNot verified',
        'Mar 2, 2025',
      ],
    ])
    expect(screen.getByRole('link', { name: 'Customer 1' })).toHaveAttribute(
      'href',
      `/ops/customers/${customer(1).id}`
    )
  })

  it('finds by what was typed, on one page, and keeps it out of the URL', async () => {
    fakeBrowser.reset('/ops/customers', 'cursor=page-2')
    const search = JSON.stringify({ search: 'jordan.lee@example.org' })
    pages[search] = page([customer(9, { name: 'Jordan Lee' })])
    const { client, unmount } = show()
    await screen.findByRole('link', { name: 'Customer 4' })
    await userEvent.type(field(), ' jordan.lee@example.org {Enter}')
    expect(
      await screen.findByRole('link', { name: 'Jordan Lee' })
    ).toBeVisible()
    expect(
      screen.getByRole('table', { name: 'The customers that match, by name' })
    ).toBeVisible()
    // The cursor belongs to the list before
    expect(asked()).toEqual(['cursor=page-2', search])
    expect(fakeBrowser.search).toBe('')

    // Back from a customer: this tab still knows what was looked for
    unmount()
    show(client)
    expect(
      await screen.findByRole('link', { name: 'Jordan Lee' })
    ).toBeVisible()
    expect(field()).toHaveValue('jordan.lee@example.org')
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(
      await screen.findByRole('link', { name: 'Customer 1' })
    ).toBeVisible()
    expect(field()).toHaveValue('')
  })

  it.each(['jo', 'jordan.lee@', '@example.org'])(
    'asks the server nothing for %j, and says what is enough',
    async (typed) => {
      show()
      await screen.findByRole('table')
      await userEvent.type(field(), `${typed}{Enter}`)
      expect(await screen.findByText(CUSTOMER_SEARCH_INVALID)).toBeVisible()
      expect(CUSTOMER_SEARCH_INVALID).toContain(String(MIN_NAME_LETTERS))
      expect(asked()).toEqual([''])
    }
  )

  it('says that more match than are shown', async () => {
    pages[JSON.stringify({ search: 'visitor' })] = page([customer(1)], {
      truncated: true,
    })
    show()
    await userEvent.type(field(), 'visitor{Enter}')
    expect(
      await screen.findByText(
        'More customers match. Type more of the name to find the rest.'
      )
    ).toBeVisible()
  })

  it('lists the frozen accounts alone, and says it calmly when there are none', async () => {
    pages['status=restricted'] = page([])
    show()
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Frozen' }))
    expect(await screen.findByText('No account is frozen')).toBeVisible()
    expect(asked()).toEqual(['', 'status=restricted'])
  })

  it('says that nobody matches, and what a search takes', async () => {
    pages[JSON.stringify({ search: 'nobody' })] = page([])
    show()
    await userEvent.type(field(), 'nobody{Enter}')
    expect(await screen.findByText('No customer matches')).toBeVisible()
    expect(screen.getByText(/Letters are compared as they are/)).toBeVisible()
  })

  it('says that it did not load', async () => {
    pages = {}
    show()
    expect(await screen.findByText('The customers did not load')).toBeVisible()
  })
})
