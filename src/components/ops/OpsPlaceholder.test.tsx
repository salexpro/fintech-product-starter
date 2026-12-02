import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A screen that is not built yet: behind its permission, it says so

const access = vi.hoisted(() => ({ permissions: [] as string[] }))

vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: { user: { id: 'user_1', name: 'Riley Chen' } },
    permissions: access.permissions,
  }),
}))
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: unknown }) => (
    <a href={href}>{children as string}</a>
  ),
}))

import { OpsPlaceholder } from './OpsPlaceholder'

/**
 * A page of the nav as it stands until its area lands. Each area
 * replaces its real page, so the case below reads this one: a test
 * pinned to a real page would break once that page is built.
 */
function PlaceholderPage() {
  return <OpsPlaceholder title="Transfers" permission="ops:transfers:read" />
}

beforeEach(() => {
  access.permissions = ['ops:console:access']
})

describe('OpsPlaceholder', () => {
  it('says the screen arrives with v0.5, to a role that may read it', async () => {
    access.permissions = ['ops:console:access', 'ops:audit:read']
    render(
      (await OpsPlaceholder({
        title: 'Audit log',
        permission: 'ops:audit:read',
      }))!
    )
    expect(
      screen.getByRole('heading', { level: 1, name: 'Audit log' })
    ).toBeVisible()
    expect(screen.getByText('This screen arrives with v0.5')).toBeVisible()
  })

  it('refuses a role without the permission, as the screen will', async () => {
    render(
      (await OpsPlaceholder({
        title: 'Audit log',
        permission: 'ops:audit:read',
      }))!
    )
    expect(
      screen.getByText('You do not have access to this area')
    ).toBeVisible()
    expect(screen.queryByText('This screen arrives with v0.5')).toBeNull()
  })

  it('is what each new path of the nav shows until its screen lands', async () => {
    access.permissions = ['ops:console:access', 'ops:transfers:read']
    // The page renders the placeholder, which reads the access itself
    const page = PlaceholderPage()
    render((await page.type(page.props))!)
    expect(
      screen.getByRole('heading', { level: 1, name: 'Transfers' })
    ).toBeVisible()
  })
})
