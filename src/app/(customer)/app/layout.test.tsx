import { readdirSync } from 'node:fs'
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Permission } from '~domain/authz/permissions'

const state = vi.hoisted(() => ({
  pathname: '/app',
  permissions: [] as Permission[],
  customer: async (): Promise<{ kind: 'person' | 'business' } | null> => null,
}))

vi.mock('next/navigation', () => ({ usePathname: () => state.pathname }))
vi.mock('~icons/acme-mark.svg', () => ({ default: () => null }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: {
      user: { id: 'user_1', name: 'Jordan Lee', email: 'jordan@example.org' },
    },
    roles: ['customer'],
    permissions: state.permissions,
  }),
  meOf: () => null,
}))
vi.mock('~server/pages/customer', () => ({
  getPageCustomer: () => state.customer(),
}))
vi.mock('~server/demo/authenticator', () => ({
  showsDemoAuthenticator: () => false,
}))
vi.mock('~server/demo/mode', () => ({ demoMode: () => false }))
vi.mock('~components/providers/AppProviders', () => ({
  AppProviders: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('~components/app/SignOutButton', () => ({
  SignOutButton: () => <button type="button">Sign out</button>,
}))

import CustomerLayout from './layout'

const show = async (pathname: string) => {
  state.pathname = pathname
  render(await CustomerLayout({ children: <p>the page</p> }))
  const [bar, tabs] = screen.getAllByRole('navigation', { name: 'Main' })
  return { bar, tabs }
}

const namesOf = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link')
    .map((link) => link.textContent)
const currentOf = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map((link) => link.textContent)

beforeEach(() => {
  state.permissions = []
  state.customer = async () => ({ kind: 'person' })
})

/** Every page of the area, as its path: "/app/trade/x". */
const paths = readdirSync(import.meta.dirname, {
  recursive: true,
  encoding: 'utf8',
})
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  .map((file) =>
    ['/app', ...file.split('/').slice(0, -1)].join('/').replace(/\[\w+\]/g, 'x')
  )

describe('the frame of the app', () => {
  it('has five tabs at the bottom of a phone', async () => {
    const { tabs } = await show('/app')
    expect(namesOf(tabs)).toEqual([
      'Home',
      'Transfers',
      'Trade',
      'Convert',
      'More',
    ])
  })

  it.each([
    ['/app', 'Home'],
    ['/app/deposit', 'Transfers'],
    ['/app/withdraw', 'Transfers'],
    ['/app/transfers/1', 'Transfers'],
    ['/app/trade/ACME', 'Trade'],
    ['/app/orders/1', 'Trade'],
    ['/app/settings/security', 'More'],
    ['/app/onboarding/check/1', 'More'],
  ])('on %s the tab %s is the current one', async (pathname, tab) => {
    const { tabs } = await show(pathname)
    expect(currentOf(tabs)).toEqual([tab])
  })

  it('finds the pages there are', () => {
    expect(paths).toContain('/app')
    expect(paths).toContain('/app/trade/x')
  })

  it.each(paths)('marks one tab on %s, whatever page it is', async (path) => {
    const { tabs } = await show(path)
    expect(currentOf(tabs)).toHaveLength(1)
  })

  it('has the links in the bar at the top of a wide screen, and the console for staff', async () => {
    const { bar } = await show('/app/orders')
    expect(namesOf(bar)).toEqual([
      'Home',
      'Transfers',
      'Trade',
      'Orders',
      'Convert',
      'Security',
    ])
    expect(currentOf(bar)).toEqual(['Orders'])
  })

  it('leads a business to its verification from the bar', async () => {
    state.customer = async () => ({ kind: 'business' })
    const { bar } = await show('/app/business')
    expect(namesOf(bar).at(-1)).toBe('Your business')
    expect(currentOf(bar)).toEqual(['Your business'])
  })

  it('is there without that link when the customer cannot be read', async () => {
    state.customer = async () => {
      throw new Error('no database')
    }
    const { bar } = await show('/app')
    expect(namesOf(bar)).toHaveLength(6)
    expect(screen.getByText('the page')).toBeVisible()
  })

  it('leads staff to the console from the bar', async () => {
    state.permissions = ['ops:console:access']
    const { bar } = await show('/app')
    expect(namesOf(bar)).toContain('Ops console')
  })
})
