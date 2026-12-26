import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { permissionsFor } from '~domain/authz/permissions'
import { fakeBrowser } from '~test/support/fake-navigation'

import { opsNavFor } from './ops-nav'
import { OpsNav } from './OpsNav'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

beforeEach(() => fakeBrowser.reset('/ops/holds/0b9f8a52'))
afterEach(() => fakeBrowser.restore())

const renderNav = (roles: Parameters<typeof permissionsFor>[0]) =>
  render(<OpsNav groups={opsNavFor(permissionsFor(roles))} />)

const menuButton = () => screen.getByRole('button', { name: /Console/ })

describe('OpsNav', () => {
  it('lists the screens in groups a screen reader can name', () => {
    renderNav(['ops_admin'])
    const nav = screen.getByRole('navigation', { name: 'Console' })
    expect(
      within(nav)
        .getAllByRole('list')
        .map((list) => list.getAttribute('aria-labelledby'))
        .map((id) => document.getElementById(id!)?.textContent)
    ).toEqual(['Queues', 'Records', 'System', 'Admin'])
    const queues = within(nav).getByRole('list', { name: 'Queues' })
    expect(
      within(queues)
        .getAllByRole('link')
        .map((link) => link.textContent)
    ).toEqual([
      'Identity reviews',
      'Business reviews',
      'Holds',
      'Travel Rule',
      'Approvals',
      'Transfers',
      'Reconciliation',
    ])
  })

  it('marks the screen that is open, also on a page under it', () => {
    renderNav(['ops_reviewer'])
    expect(screen.getByRole('link', { name: 'Holds' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByRole('link', { name: 'Users' })).not.toHaveAttribute(
      'aria-current'
    )
    expect(menuButton()).toHaveTextContent('Holds')
  })

  it('shows a reviewer no audit log', () => {
    renderNav(['ops_reviewer'])
    expect(screen.queryByRole('link', { name: 'Audit log' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Ledger' })).toBeVisible()
  })

  it('opens and closes on a phone, and closes when another screen opens', async () => {
    renderNav(['ops_admin'])
    const list = document.getElementById(
      menuButton().getAttribute('aria-controls')!
    )!
    expect(menuButton()).toHaveAttribute('aria-expanded', 'false')
    expect(list).toHaveClass('hidden', 'lg:flex')

    await userEvent.click(menuButton())
    expect(menuButton()).toHaveAttribute('aria-expanded', 'true')
    expect(list).toHaveClass('flex')
    expect(list).not.toHaveClass('hidden')

    act(() => fakeBrowser.push('/ops/outbox'))
    expect(menuButton()).toHaveAttribute('aria-expanded', 'false')
    expect(menuButton()).toHaveTextContent('Outbox')
  })

  it('never scrolls sideways, and hides its button on a wide screen', () => {
    const { container } = renderNav(['ops_admin'])
    expect(container.innerHTML).not.toMatch(/overflow-x|whitespace-nowrap/)
    expect(menuButton()).toHaveClass('lg:hidden', 'w-full')
  })
})
