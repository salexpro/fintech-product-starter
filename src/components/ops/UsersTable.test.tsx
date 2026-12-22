import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { UserWithRoles } from '~lib/api/types'

const me = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('~components/auth/use-me', () => ({
  meQueryKey: ['me'],
  useMe: () => ({
    data: { stepUpEnforced: false, permissions: me.permissions },
  }),
}))
const post = vi.hoisted(() => vi.fn())
vi.mock('~lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~lib/api/client')>()),
  api: { POST: post },
}))
// Nothing is read from the server: the list is in the cache
vi.stubGlobal(
  'fetch',
  vi.fn(() => new Promise<Response>(() => {}))
)

import { UsersTable } from './UsersTable'
import { usersQueryOptions } from './users-query'

const users = [
  {
    id: 'user_1',
    name: 'Sam Rivera',
    email: 'sam@example.org',
    twoFactorEnabled: false,
    roles: ['customer'],
  },
  {
    id: 'user_2',
    name: 'Morgan Diaz',
    email: 'morgan@example.org',
    twoFactorEnabled: true,
    roles: ['ops_admin'],
  },
] as UserWithRoles[]

function renderTable() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(usersQueryOptions.queryKey, { users } as never)
  return render(
    <QueryClientProvider client={client}>
      <UsersTable />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  me.permissions = ['ops:users:read', 'ops:roles:assign']
})

describe('UsersTable', () => {
  it('shows each user as a card on a phone, with the role editor, and the table from the small breakpoint up', () => {
    renderTable()
    expect(screen.getByRole('table').parentElement).toHaveClass(
      'hidden',
      'sm:block'
    )
    const cards = screen.getByRole('list', {
      name: 'Users and the roles they hold',
    })
    expect(cards).toHaveClass('sm:hidden')
    const [sam, morgan] = within(cards).getAllByRole('listitem')
    expect(sam).toHaveTextContent('Sam Rivera')
    expect(sam).toHaveTextContent('sam@example.org')
    expect(
      within(sam).getByRole('group', { name: 'Roles of Sam Rivera' })
    ).toBeVisible()
    expect(
      within(sam).getByRole('checkbox', { name: 'Customer' })
    ).toBeChecked()
    expect(
      within(sam).getByRole('button', { name: 'Save the roles of Sam Rivera' })
    ).toBeVisible()
    expect(morgan).toHaveTextContent('Morgan Diaz')
  })

  it('leaves the role editor out of the cards for a reader who cannot change roles', () => {
    me.permissions = ['ops:users:read']
    renderTable()
    const cards = screen.getByRole('list', {
      name: 'Users and the roles they hold',
    })
    const [sam] = within(cards).getAllByRole('listitem')
    expect(sam).toHaveTextContent('Sam Rivera')
    expect(sam).toHaveTextContent('Customer')
    expect(within(sam).queryByRole('checkbox')).toBeNull()
    expect(within(sam).queryByRole('button')).toBeNull()
  })

  it('says where people see it that a change of roles was saved', async () => {
    me.permissions = ['ops:roles:assign']
    post.mockResolvedValue({ data: { ok: true } })
    renderTable()
    const status = screen.getByRole('status')
    // Nothing to say yet, and nothing on screen
    expect(status).toBeEmptyDOMElement()
    expect(status).toHaveClass('sr-only')

    const user = userEvent.setup()
    const card = within(
      screen.getByRole('list', { name: 'Users and the roles they hold' })
    )
    await user.click(card.getAllByRole('checkbox', { name: 'Auditor' })[0])
    await user.click(
      card.getByRole('button', { name: 'Save the roles of Sam Rivera' })
    )
    await waitFor(() =>
      expect(status).toHaveTextContent('The roles of Sam Rivera were saved.')
    )
    expect(status).not.toHaveClass('sr-only')
  })

  it('says a change was sent for approval, and never that it was saved', async () => {
    me.permissions = ['ops:roles:assign']
    post.mockResolvedValue({ data: { approvalId: 'request-1' } })
    renderTable()
    const user = userEvent.setup()
    const card = within(
      screen.getByRole('list', { name: 'Users and the roles they hold' })
    )
    const reviewer = card.getAllByRole('checkbox', { name: 'Ops reviewer' })[0]
    await user.click(reviewer)
    await user.click(
      card.getByRole('button', { name: 'Save the roles of Sam Rivera' })
    )
    const status = screen.getByRole('status')
    await waitFor(() => expect(status).toHaveTextContent('Sent for approval.'))
    expect(document.body).not.toHaveTextContent(/were saved/)
    expect(
      within(status).getByRole('link', { name: 'Open the request' })
    ).toHaveAttribute('href', '/ops/approvals/request-1')
    // The boxes show what the user holds, not what was asked for
    expect(reviewer).not.toBeChecked()
  })
})
