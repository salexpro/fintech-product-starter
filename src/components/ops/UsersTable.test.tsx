import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { UserWithRoles } from '~lib/api/types'

const me = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('~components/auth/use-me', () => ({
  meQueryKey: ['me'],
  useMe: () => ({
    data: { stepUpEnforced: false, permissions: me.permissions },
  }),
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
})
