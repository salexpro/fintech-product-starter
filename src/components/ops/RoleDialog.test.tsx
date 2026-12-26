import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Role } from '~domain/authz/roles'
import { ApiError } from '~lib/api/errors'
import type { UserWithRoles } from '~lib/api/types'
import { answersPrompts } from '~test/support/code-prompt'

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

import { RoleDialog } from './RoleDialog'

const userWith = (roles: Role[], twoFactorEnabled = true): UserWithRoles =>
  ({
    id: 'user_1',
    name: 'Sam Rivera',
    email: 'sam@example.org',
    roles,
    twoFactorEnabled,
  }) as UserWithRoles

const saved = vi.fn()
const openChange = vi.fn()

function renderDialog(roles: Role[], twoFactorEnabled = true) {
  const client = new QueryClient()
  const withRoles = (now: Role[]) => (
    <QueryClientProvider client={client}>
      <RoleDialog
        user={userWith(now, twoFactorEnabled)}
        open
        onOpenChange={openChange}
        onSaved={saved}
      />
    </QueryClientProvider>
  )
  const { rerender, unmount } = render(withRoles(roles))
  return {
    unmount,
    /** The list was read again, and brings these. */
    listBrings: (now: Role[]) => rerender(withRoles(now)),
  }
}

const saveButton = () => screen.getByRole('button', { name: 'Save roles' })
const roleBox = (name: string) => screen.getByRole('checkbox', { name })

beforeEach(() => {
  stepUp.enforced = false
  saved.mockReset()
  openChange.mockReset()
  post.mockReset()
  post.mockResolvedValue({ data: { ok: true } })
})

describe('RoleDialog', () => {
  it('shows every role of a user who holds two, what each is for, and nothing to save yet', () => {
    renderDialog(['ops_reviewer', 'auditor'])
    expect(
      screen.getByRole('dialog', { name: 'Roles of Sam Rivera' })
    ).toBeVisible()
    expect(roleBox('Auditor')).toHaveAccessibleDescription(
      'Reads the console and the audit log, and changes nothing.'
    )
    expect(roleBox('Ops reviewer')).toBeChecked()
    expect(roleBox('Auditor')).toBeChecked()
    expect(roleBox('Ops admin')).not.toBeChecked()
    expect(saveButton()).toBeDisabled()
  })

  it('keeps both roles of a user when one more is added', async () => {
    const user = userEvent.setup()
    renderDialog(['ops_reviewer', 'auditor'])
    await user.click(roleBox('Ops admin'))
    await user.click(saveButton())

    await waitFor(() => expect(post).toHaveBeenCalled())
    const { body } = post.mock.calls[0][1] as { body: { roles: Role[] } }
    expect([...body.roles].sort()).toEqual(
      ['auditor', 'ops_admin', 'ops_reviewer'].sort()
    )
  })

  it('removes only the role that was unticked', async () => {
    const user = userEvent.setup()
    renderDialog(['ops_reviewer', 'auditor'])
    await user.click(roleBox('Auditor'))
    await user.click(saveButton())
    await waitFor(() => expect(post).toHaveBeenCalled())
    expect(
      (post.mock.calls[0][1] as { body: { roles: Role[] } }).body.roles
    ).toEqual(['ops_reviewer'])
  })

  it('can take every role away', async () => {
    const user = userEvent.setup()
    renderDialog(['auditor'])
    await user.click(roleBox('Auditor'))
    await user.click(saveButton())
    await waitFor(() => expect(post).toHaveBeenCalled())
    expect(
      (post.mock.calls[0][1] as { body: { roles: Role[] } }).body.roles
    ).toEqual([])
  })

  describe('the code for a change', () => {
    const prompt = answersPrompts()

    it('is asked for this person and these roles, before anything is sent', async () => {
      stepUp.enforced = true
      const user = userEvent.setup()
      renderDialog(['customer'])
      await user.click(roleBox('Auditor'))
      await user.click(saveButton())
      await waitFor(() => expect(post).toHaveBeenCalledTimes(1))

      const { params, body } = post.mock.calls[0][1] as {
        params: { path: unknown }
        body: { roles: Role[] }
      }
      expect(body.roles).toEqual(['customer', 'auditor'])
      expect(prompt).toHaveBeenCalledExactlyOnceWith({
        scope: 'ops:role:assign',
        // The very request that is sent, or the server refuses the code
        request: { params: params.path, body },
        approval: {
          title: 'Change roles',
          facts: [
            { label: 'Person', value: 'Sam Rivera' },
            { label: 'Roles', value: 'Customer, Auditor' },
          ],
        },
      })
    })

    it('says None for somebody who is left with no role', async () => {
      stepUp.enforced = true
      const user = userEvent.setup()
      renderDialog(['auditor'])
      await user.click(roleBox('Auditor'))
      await user.click(saveButton())
      await waitFor(() => expect(prompt).toHaveBeenCalled())
      expect(prompt.mock.calls[0][0].approval?.facts.at(-1)).toEqual({
        label: 'Roles',
        value: 'None',
      })
    })
  })

  it('closes once a save went through, and tells the page, which outlives it', async () => {
    const user = userEvent.setup()
    renderDialog(['customer'])
    await user.click(roleBox('Auditor'))
    expect(saved).not.toHaveBeenCalled()
    await user.click(saveButton())
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
    expect(saved).toHaveBeenCalledWith(null)
    expect(openChange).toHaveBeenCalledWith(false)
  })

  it('passes on the request of a change that waits for a second person', async () => {
    post.mockResolvedValue({ data: { approvalId: 'request-1' } })
    const user = userEvent.setup()
    renderDialog(['customer'])
    await user.click(roleBox('Ops reviewer'))
    await user.click(saveButton())
    await waitFor(() => expect(saved).toHaveBeenCalledWith('request-1'))
  })

  it('stays open with the reason when the server refuses', async () => {
    post.mockRejectedValue(new Error('refused'))
    const user = userEvent.setup()
    renderDialog(['ops_admin'])
    await user.click(roleBox('Ops admin'))
    await user.click(saveButton())
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(saved).not.toHaveBeenCalled()
    expect(openChange).not.toHaveBeenCalled()
  })

  it('sends the roles it showed, and takes on others when somebody changed them meanwhile', async () => {
    post.mockRejectedValueOnce(
      new ApiError(409, {
        type: 'about:blank',
        title: 'Conflict',
        status: 409,
        code: 'STALE_RECORD',
        detail: 'This changed while you were looking at it.',
        requestId: 'req_1',
      })
    )
    const user = userEvent.setup()
    const { listBrings } = renderDialog(['ops_reviewer'])
    await user.click(roleBox('Auditor'))
    await user.click(saveButton())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This changed while you were looking at it.'
    )
    expect((post.mock.calls[0][1] as { body: unknown }).body).toEqual({
      roles: ['ops_reviewer', 'auditor'],
      expectedRoles: ['ops_reviewer'],
    })

    // Another admin had taken the reviewer role away
    listBrings([])
    expect(screen.getByText(/Somebody else changed the roles/)).toBeVisible()
    expect(roleBox('Ops reviewer')).not.toBeChecked()
    await user.click(roleBox('Auditor'))
    await user.click(saveButton())
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect((post.mock.calls[1][1] as { body: unknown }).body).toEqual({
      roles: ['auditor'],
      expectedRoles: [],
    })
  })

  it('says what taking the customer role away does, and that the money stays', async () => {
    const user = userEvent.setup()
    renderDialog(['customer'])
    const words =
      'Without the customer role Sam Rivera cannot open their account. The money in it stays theirs.'
    expect(screen.queryByText(words)).toBeNull()
    await user.click(roleBox('Customer'))
    expect(screen.getByText(words)).toBeVisible()
  })

  it('warns before a staff role goes to someone with no second factor', async () => {
    stepUp.enforced = true
    const user = userEvent.setup()
    renderDialog(['customer'], false)
    const warning =
      'Sam Rivera has no second factor. The actions that ask for a code stay closed to them until they set one up.'
    // Nothing to warn of yet: they hold no staff role and none is ticked
    expect(screen.queryByText(warning)).toBeNull()
    await user.click(roleBox('Ops reviewer'))
    expect(screen.getByText(warning)).toBeVisible()
    // It is a word of caution, not a refusal
    expect(saveButton()).toBeEnabled()
    await user.click(roleBox('Ops reviewer'))
    expect(screen.queryByText(warning)).toBeNull()
  })

  it('does not warn while codes are switched off, when no action asks for one', async () => {
    // stepUp.enforced is false: the kill switch is on
    const user = userEvent.setup()
    renderDialog(['customer'], false)
    await user.click(roleBox('Ops reviewer'))
    expect(screen.queryByText(/has no second factor/)).toBeNull()
  })

  it('says nothing of a second factor to someone who has one, or who only becomes a customer', async () => {
    stepUp.enforced = true
    const user = userEvent.setup()
    const { unmount } = renderDialog(['customer'])
    await user.click(roleBox('Ops admin'))
    expect(screen.queryByText(/has no second factor/)).toBeNull()
    unmount()
    renderDialog([], false)
    await user.click(roleBox('Customer'))
    expect(screen.queryByText(/has no second factor/)).toBeNull()
  })
})
