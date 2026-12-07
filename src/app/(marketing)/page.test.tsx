import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import HomePage from './page'

beforeEach(() => {
  demo.on = false
})

describe('the landing page', () => {
  it('leads with a way into the demo in demo mode', () => {
    demo.on = true
    render(<HomePage />)
    const links = screen.getAllByRole('link')
    const tryIt = screen.getByRole('link', { name: 'Try the demo' })
    expect(tryIt).toHaveAttribute('href', '/demo')
    // First in the page, before the repository
    expect(links.indexOf(tryIt)).toBeLessThan(
      links.indexOf(screen.getByRole('link', { name: 'View on GitHub' }))
    )
  })

  it('keeps each amount of the activity card on one line with its currency', () => {
    render(<HomePage />)
    for (const amount of ['+1,200.00 USD', '−250.00 USD', '−480.00 ACUSD']) {
      // A narrow phone wraps the description beside it instead
      const row = screen.getByText(amount).closest('div')
      expect(row?.className).toMatch(/(^|\s)\[&>dd\]:shrink-0(\s|$)/)
      expect(row?.className).toMatch(/(^|\s)\[&>dd\]:whitespace-nowrap(\s|$)/)
    }
  })

  it('is as it was outside demo mode: no demo, and the repository first', () => {
    const { container } = render(<HomePage />)
    expect(screen.queryByRole('link', { name: 'Try the demo' })).toBeNull()
    expect(container.querySelector('a[href="/demo"]')).toBeNull()
    const github = screen.getByRole('link', { name: 'View on GitHub' })
    // The primary button, not the outline one it becomes beside the demo
    expect(github.className).toMatch(/\bbg-brand\b/)
    expect(github.className).not.toMatch(/\bborder-border-strong\b/)
  })
})
