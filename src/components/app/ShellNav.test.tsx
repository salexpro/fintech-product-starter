import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { ShellNav } from './ShellNav'

const at = vi.hoisted(() => ({ path: '/app' }))
vi.mock('next/navigation', () => ({ usePathname: () => at.path }))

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

  it('slides one mark from the page before to the one that is open', () => {
    // The test DOM lays nothing out, so each link gets a place here
    const place = (
      name: 'offsetLeft' | 'offsetWidth',
      of: (n: number) => number
    ) =>
      vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (
        this: HTMLElement
      ) {
        return of([...this.parentElement!.children].indexOf(this))
      })
    const spies = [
      place('offsetLeft', (n) => n * 80),
      place('offsetWidth', (n) => 60 + n),
    ]
    const nav = (
      <ShellNav
        links={[
          { href: '/app', label: 'Home', exact: true },
          { href: '/app/orders', label: 'Orders' },
        ]}
      />
    )
    const { container, rerender } = render(nav)
    const mark = container.querySelector<HTMLElement>('[data-slot=open-page]')!
    expect(mark.style.translate).toBe('0px 0px')
    expect(mark).toHaveClass('motion-reduce:transition-none')
    // One mark, and not a second one under the link itself
    expect(screen.getByRole('link', { name: 'Home' })).not.toHaveClass(
      'bg-surface-muted'
    )

    at.path = '/app/orders/1'
    rerender(
      <ShellNav
        links={[
          { href: '/app', label: 'Home', exact: true },
          { href: '/app/orders', label: 'Orders' },
        ]}
      />
    )
    return vi
      .waitFor(() => {
        expect(mark.style.translate).toBe('80px 0px')
        expect(mark.style.width).toBe('61px')
      })
      .finally(() => {
        at.path = '/app'
        for (const spy of spies) spy.mockRestore()
      })
  })
})
