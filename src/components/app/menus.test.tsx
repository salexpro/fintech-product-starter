import { render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { OpsNav } from '~components/ops/OpsNav'
import { opsNavFor } from '~components/ops/ops-nav'
import { permissionsFor } from '~domain/authz/permissions'

vi.mock('next/navigation', () => ({ usePathname: () => '/' }))
vi.mock('next/link', () => ({
  default: ({
    prefetch,
    href,
    children,
  }: ComponentProps<'a'> & { prefetch?: boolean | null }) => (
    <a href={href} data-prefetch={String(prefetch)}>
      {children}
    </a>
  ),
  useLinkStatus: () => ({ pending: false }),
}))

import { BackLink } from './BackLink'
import { ShellNav } from './ShellNav'
import { TabBar } from './TabBar'

// Their outlines are read as they come into sight, so that one trip is left
// when somebody presses. All others read nothing until somebody is about to.
describe('the links that are always there', () => {
  it.each([
    [
      'the top of the app',
      <ShellNav key="nav" links={[{ href: '/app', label: 'Home' }]} />,
    ],
    [
      'the bar of a phone',
      <TabBar
        key="bar"
        tabs={[{ href: '/app', label: 'Home', icon: 'home' }]}
      />,
    ],
    [
      'the console',
      <OpsNav key="ops" groups={opsNavFor(permissionsFor(['ops_admin']))} />,
    ],
    ['the way back', <BackLink key="back" href="/app" label="Home" />],
  ])('%s has the outline of each page ready', (_, menu) => {
    render(menu)
    const links = screen.getAllByRole('link', { hidden: true })
    expect(new Set(links.map((link) => link.dataset.prefetch))).toEqual(
      new Set(['null'])
    )
  })
})
