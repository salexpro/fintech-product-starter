import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Role } from '~domain/authz/roles'
import type { UserWithRoles } from '~lib/api/types'

const post = vi.hoisted(() => vi.fn())
vi.mock('~lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~lib/api/client')>()),
  api: { POST: post },
}))
// No grant is asked for: the kill switch is on in this test
vi.mock('~components/auth/use-me', () => ({
  meQueryKey: ['me'],
  useMe: () => ({ data: { stepUpEnforced: false } }),
}))

import { RoleEditor } from './RoleEditor'

const userWith = (roles: Role[]): UserWithRoles =>
  ({
    id: 'user_1',
    name: 'Sam Rivera',
    email: 'sam@example.org',
    roles,
  }) as UserWithRoles

function renderEditor(roles: Role[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RoleEditor user={userWith(roles)} />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  post.mockReset()
  post.mockResolvedValue({ data: { ok: true } })
})

describe('RoleEditor', () => {
  it('shows every role of a user who holds two, and nothing to save yet', () => {
    renderEditor(['ops_reviewer', 'auditor'])
    expect(screen.getByRole('checkbox', { name: 'Ops reviewer' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Auditor' })).toBeChecked()
    expect(
      screen.getByRole('checkbox', { name: 'Ops admin' })
    ).not.toBeChecked()
    expect(
      screen.getByRole('button', { name: 'Save the roles of Sam Rivera' })
    ).toBeDisabled()
  })

  it('keeps both roles of a user when one more is added', async () => {
    const user = userEvent.setup()
    renderEditor(['ops_reviewer', 'auditor'])
    await user.click(screen.getByRole('checkbox', { name: 'Ops admin' }))
    await user.click(
      screen.getByRole('button', { name: 'Save the roles of Sam Rivera' })
    )

    await waitFor(() => expect(post).toHaveBeenCalled())
    const { body } = post.mock.calls[0][1] as { body: { roles: Role[] } }
    expect([...body.roles].sort()).toEqual(
      ['auditor', 'ops_admin', 'ops_reviewer'].sort()
    )
  })

  it('removes only the role that was unticked', async () => {
    const user = userEvent.setup()
    renderEditor(['ops_reviewer', 'auditor'])
    await user.click(screen.getByRole('checkbox', { name: 'Auditor' }))
    await user.click(
      screen.getByRole('button', { name: 'Save the roles of Sam Rivera' })
    )
    await waitFor(() => expect(post).toHaveBeenCalled())
    expect(
      (post.mock.calls[0][1] as { body: { roles: Role[] } }).body.roles
    ).toEqual(['ops_reviewer'])
  })

  it('can take every role away', async () => {
    const user = userEvent.setup()
    renderEditor(['auditor'])
    await user.click(screen.getByRole('checkbox', { name: 'Auditor' }))
    await user.click(
      screen.getByRole('button', { name: 'Save the roles of Sam Rivera' })
    )
    await waitFor(() => expect(post).toHaveBeenCalled())
    expect(
      (post.mock.calls[0][1] as { body: { roles: Role[] } }).body.roles
    ).toEqual([])
  })
})
