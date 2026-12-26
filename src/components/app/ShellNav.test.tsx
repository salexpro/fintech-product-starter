import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { ShellNav } from './ShellNav'

vi.mock('next/navigation', () => ({ usePathname: () => '/app' }))

describe('ShellNav', () => {
  it('wraps its links instead of scrolling inside a strip, so none is cut off on a phone', () => {
    render(
      <ShellNav
        links={[
          { href: '/app', label: 'Home', exact: true },
          { href: '/app/orders', label: 'Orders' },
        ]}
      />
    )
    const nav = screen.getByRole('navigation', { name: 'Main' })
    expect(nav).toHaveClass('flex-wrap')
    expect(nav.className).not.toMatch(/overflow-x/)
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page'
    )
  })
})
