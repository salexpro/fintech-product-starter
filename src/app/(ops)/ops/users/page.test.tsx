import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The help text of the user list: it is about roles, plural, and says
// whether the reader can change them.

const access = vi.hoisted(() => ({ permissions: [] as string[] }))

vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: { user: { id: 'user_1', name: 'Morgan Admin' } },
    permissions: access.permissions,
  }),
}))
// It reads the users from the API on mount
vi.mock('~components/ops/UsersTable', () => ({
  UsersTable: () => <p>users table</p>,
}))

import UsersPage from './page'

beforeEach(() => {
  access.permissions = ['ops:users:read']
})

describe('the users page', () => {
  it('speaks of the roles each user holds, and of what a change asks for', async () => {
    access.permissions = ['ops:users:read', 'ops:roles:assign']
    render((await UsersPage())!)
    expect(
      screen.getByText(/Everyone who can sign in, and the roles each one holds/)
    ).toBeVisible()
    expect(screen.getByText(/asks for your code/)).toBeVisible()
  })

  it('tells a reader who cannot change roles that they cannot', async () => {
    render((await UsersPage())!)
    expect(
      screen.getByText(/Everyone who can sign in, and the roles each one holds/)
    ).toBeVisible()
    expect(screen.getByText(/cannot change it/)).toBeVisible()
  })
})
