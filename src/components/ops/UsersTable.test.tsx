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

const rowOf = (name: string) =>
  screen.getByRole('row', { name: new RegExp(`^${name}`) })

const changeRolesOf = (name: string) =>
  screen.getByRole('button', { name: `Change the roles of ${name}` })

describe('UsersTable', () => {
  it('is a table: a row for each user, with who they are, their roles and their second factor', () => {
    renderTable()
    const table = screen.getByRole('table', {
      name: 'Users and the roles they hold, by name',
    })
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent)
    ).toEqual(['User', 'Email', 'Roles', 'Second factor', 'Change'])
    const sam = within(rowOf('Sam Rivera'))
    expect(sam.getByText('sam@example.org')).toBeVisible()
    expect(sam.getByText('Customer')).toBeVisible()
    expect(sam.getByText('Off')).toBeVisible()
    // The roles are changed in a dialog: no boxes in the table
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('opens the roles of one user in a dialog, and gives focus back to its button', async () => {
    renderTable()
    const user = userEvent.setup()
    await user.click(changeRolesOf('Morgan Diaz'))
    const dialog = screen.getByRole('dialog', { name: 'Roles of Morgan Diaz' })
    expect(
      within(dialog).getByRole('checkbox', { name: 'Ops admin' })
    ).toBeChecked()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(changeRolesOf('Morgan Diaz')).toHaveFocus()
  })

  it('leaves the way to change roles out for a reader who cannot', () => {
    me.permissions = ['ops:users:read']
    renderTable()
    expect(within(rowOf('Sam Rivera')).getByText('Customer')).toBeVisible()
    expect(screen.queryByRole('columnheader', { name: 'Change' })).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('says over the table that a change of roles was saved', async () => {
    post.mockResolvedValue({ data: { ok: true } })
    renderTable()
    const status = screen.getByRole('status')
    // Nothing to say yet, and nothing on screen
    expect(status).toBeEmptyDOMElement()
    expect(status).toHaveClass('sr-only')

    const user = userEvent.setup()
    await user.click(changeRolesOf('Sam Rivera'))
    await user.click(screen.getByRole('checkbox', { name: 'Auditor' }))
    await user.click(screen.getByRole('button', { name: 'Save roles' }))
    await waitFor(() =>
      expect(status).toHaveTextContent('The roles of Sam Rivera were saved.')
    )
    expect(status).not.toHaveClass('sr-only')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says a change was sent for approval, and never that it was saved', async () => {
    post.mockResolvedValue({ data: { approvalId: 'request-1' } })
    renderTable()
    const user = userEvent.setup()
    await user.click(changeRolesOf('Sam Rivera'))
    await user.click(screen.getByRole('checkbox', { name: 'Ops reviewer' }))
    await user.click(screen.getByRole('button', { name: 'Save roles' }))
    const status = screen.getByRole('status')
    await waitFor(() => expect(status).toHaveTextContent('Sent for approval.'))
    expect(document.body).not.toHaveTextContent(/were saved/)
    expect(
      within(status).getByRole('link', { name: 'Open the request' })
    ).toHaveAttribute('href', '/ops/approvals/request-1')
    // The table shows what the user holds, not what was asked for
    expect(within(rowOf('Sam Rivera')).queryByText('Ops reviewer')).toBeNull()
  })
})
