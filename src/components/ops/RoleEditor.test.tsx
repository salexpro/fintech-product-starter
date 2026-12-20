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
// No grant is asked for unless a test says so: the kill switch is on
const stepUp = vi.hoisted(() => ({ enforced: false }))
vi.mock('~components/auth/use-me', () => ({
  meQueryKey: ['me'],
  useMe: () => ({ data: { stepUpEnforced: stepUp.enforced } }),
}))

import { RoleEditor } from './RoleEditor'

const userWith = (roles: Role[], twoFactorEnabled = true): UserWithRoles =>
  ({
    id: 'user_1',
    name: 'Sam Rivera',
    email: 'sam@example.org',
    roles,
    twoFactorEnabled,
  }) as UserWithRoles

const saved = vi.fn()

function renderEditor(roles: Role[], twoFactorEnabled = true) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <RoleEditor user={userWith(roles, twoFactorEnabled)} onSaved={saved} />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  stepUp.enforced = false
  saved.mockReset()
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
  it('tells the page when a save went through, so it can say so where people see it', async () => {
    const user = userEvent.setup()
    renderEditor(['customer'])
    await user.click(screen.getByRole('checkbox', { name: 'Auditor' }))
    expect(saved).not.toHaveBeenCalled()
    await user.click(
      screen.getByRole('button', { name: 'Save the roles of Sam Rivera' })
    )
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
  })

  it('warns before a staff role goes to someone with no second factor', async () => {
    stepUp.enforced = true
    const user = userEvent.setup()
    renderEditor(['customer'], false)
    const warning =
      'Sam Rivera has no second factor. The actions that ask for a code stay closed to them until they set one up.'
    // Nothing to warn of yet: they hold no staff role and none is ticked
    expect(screen.queryByText(warning)).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: 'Ops reviewer' }))
    expect(screen.getByText(warning)).toBeVisible()
    // It is a word of caution, not a refusal
    expect(
      screen.getByRole('button', { name: 'Save the roles of Sam Rivera' })
    ).toBeEnabled()
    await user.click(screen.getByRole('checkbox', { name: 'Ops reviewer' }))
    expect(screen.queryByText(warning)).toBeNull()
  })

  it('does not warn while codes are switched off, when no action asks for one', async () => {
    // stepUp.enforced is false: the kill switch is on
    const user = userEvent.setup()
    renderEditor(['customer'], false)
    await user.click(screen.getByRole('checkbox', { name: 'Ops reviewer' }))
    expect(screen.queryByText(/has no second factor/)).toBeNull()
  })

  it('says nothing of a second factor to someone who has one, or who only becomes a customer', async () => {
    stepUp.enforced = true
    const user = userEvent.setup()
    const { unmount } = renderEditor(['customer'])
    await user.click(screen.getByRole('checkbox', { name: 'Ops admin' }))
    expect(screen.queryByText(/has no second factor/)).toBeNull()
    unmount()
    renderEditor([], false)
    await user.click(screen.getByRole('checkbox', { name: 'Customer' }))
    expect(screen.queryByText(/has no second factor/)).toBeNull()
  })
})
