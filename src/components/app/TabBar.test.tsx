import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { TabBar } from './TabBar'

vi.mock('next/navigation', () => ({ usePathname: () => '/app/orders/1' }))

describe('TabBar', () => {
  it('marks the tab the page belongs to, for the eye and for a screen reader', () => {
    render(
      <TabBar
        tabs={[
          { href: '/app', label: 'Home', icon: 'home', exact: true },
          {
            href: '/app/trade',
            label: 'Trade',
            icon: 'trade',
            also: ['/app/orders'],
          },
        ]}
      />
    )
    const [home, trade] = screen.getAllByRole('link')
    expect(home).not.toHaveAttribute('aria-current')
    expect(home).toHaveClass('text-fg-muted')
    expect(trade).toHaveAttribute('aria-current', 'page')
    expect(trade).toHaveClass('text-brand-fg')
    // The icon says nothing the word does not
    expect(trade).toHaveAccessibleName('Trade')
  })

  it('stays under the thumb, clear of the bar a phone draws there, and only on a phone', () => {
    render(<TabBar tabs={[{ href: '/app', label: 'Home', icon: 'home' }]} />)
    expect(screen.getByRole('navigation', { name: 'Main' })).toHaveClass(
      'sticky',
      'bottom-0',
      'pb-[env(safe-area-inset-bottom)]',
      'md:hidden'
    )
  })
})
