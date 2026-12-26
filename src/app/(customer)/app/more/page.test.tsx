import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Permission } from '~domain/authz/permissions'

const state = vi.hoisted(() => ({
  customer: null as { kind: 'person' | 'business' } | null,
  permissions: [] as Permission[],
  demo: false,
}))

vi.mock('~server/demo/mode', () => ({ demoMode: () => state.demo }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: {
      user: { id: 'user_1', name: 'Jordan Lee', email: 'jordan@example.org' },
    },
    permissions: state.permissions,
  }),
}))
vi.mock('~server/pages/customer', () => ({
  getPageCustomer: async () => state.customer,
}))
vi.mock('~components/app/SignOutButton', () => ({
  SignOutButton: ({ to }: { to?: string }) => (
    <button type="button">Sign out{to && `, to ${to}`}</button>
  ),
}))

import MorePage from './page'

const show = async () => {
  render((await MorePage())!)
  return screen
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')])
}

beforeEach(() => {
  state.customer = { kind: 'person' }
  state.permissions = []
  state.demo = false
})

describe('the More page of a phone', () => {
  it('has what the tab bar has no room for, who is signed in, and the way out', async () => {
    expect(await show()).toEqual([
      ['Orders', '/app/orders'],
      ['Security', '/app/settings/security'],
    ])
    expect(screen.getByText('Jordan Lee')).toBeVisible()
    expect(screen.getByText('jordan@example.org')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible()
  })

  it('has the verification of a business for one', async () => {
    state.customer = { kind: 'business' }
    expect(await show()).toContainEqual(['Your business', '/app/business'])
  })

  it('has the console for staff, who have no customer record', async () => {
    state.customer = null
    state.permissions = ['ops:console:access']
    expect(await show()).toContainEqual(['Ops console', '/ops'])
  })

  it('signs out to the choice of people in the demo', async () => {
    state.demo = true
    await show()
    expect(
      screen.getByRole('button', { name: 'Sign out, to /demo' })
    ).toBeVisible()
  })
})
