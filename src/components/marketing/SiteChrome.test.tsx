import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { siteConfig } from '~lib/site'

import { SiteFooter } from './SiteFooter'
import { SiteHeader } from './SiteHeader'

beforeEach(() => {
  demo.on = false
})

describe('the bar over the marketing pages', () => {
  it("carries the starter's name, not the sample product's brand", () => {
    render(<SiteHeader />)
    const home = screen.getByRole('link', { name: siteConfig.name })
    expect(home).toHaveAttribute('href', '/')
    expect(home.textContent).toBe(siteConfig.name)
  })

  it('leads to the parts of the landing page and to the repository', () => {
    // The same on the public demo: the bar makes no offer
    for (const on of [false, true]) {
      demo.on = on
      const { unmount } = render(<SiteHeader />)
      expect(
        screen.getAllByRole('link').map((link) => link.getAttribute('href'))
      ).toEqual(['/', '#handles', '#engineers', siteConfig.repoUrl])
      unmount()
    }
  })

  it('leads within the page by plain links, so the keyboard lands where the eye does', () => {
    render(<SiteHeader />)
    // A link the router handles scrolls the page and leaves the focus in
    // the bar. A plain link to a part of the page moves both.
    for (const name of ['What it handles', 'For engineers']) {
      const link = screen.getByRole('link', { name })
      expect(link.getAttribute('href')).toMatch(/^#/)
    }
  })
})

describe('the foot of the marketing pages', () => {
  it('leads to the source, and leaves the author to the page', () => {
    // On the public demo too: the card on the page says who, and how to ask
    demo.on = true
    render(<SiteFooter />)
    expect(
      screen.getByRole('link', { name: 'Source on GitHub' })
    ).toHaveAttribute('href', siteConfig.repoUrl)
    expect(screen.queryByText(/Built by/)).toBeNull()
  })
})
