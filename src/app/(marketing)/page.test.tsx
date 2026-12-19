import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { siteConfig } from '~lib/site'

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

  it('shows the product at work in a film, in demo mode and out of it', () => {
    for (const on of [false, true]) {
      demo.on = on
      const { unmount } = render(<HomePage />)
      expect(screen.getByLabelText('The demo at work').tagName).toBe('VIDEO')
      unmount()
    }
  })

  it('names who built it on the public demo, with a way to reach them', () => {
    demo.on = true
    render(<HomePage />)
    expect(
      screen.getByRole('heading', {
        name: `Built by ${siteConfig.author.name}`,
      })
    ).toBeVisible()
    const site = screen.getByRole('link', { name: 'salex.pro' })
    expect(site).toHaveAttribute('href', siteConfig.author.url)
    // With the referrer, so the author's site sees a visit from here
    expect(site).not.toHaveAttribute('rel')
    expect(site).not.toHaveAttribute('target')
  })

  it('is as it was outside demo mode: no demo, and the repository first', () => {
    const { container } = render(<HomePage />)
    expect(screen.queryByRole('link', { name: 'Try the demo' })).toBeNull()
    expect(container.querySelector('a[href="/demo"]')).toBeNull()
    // A clone has an author of its own
    expect(screen.queryByRole('heading', { name: /^Built by/ })).toBeNull()
    const github = screen.getByRole('link', { name: 'View on GitHub' })
    // The primary button, not the outline one it becomes beside the demo
    expect(github.className).toMatch(/\bbg-brand\b/)
    expect(github.className).not.toMatch(/\bborder-border-strong\b/)
  })
})
