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

const { author } = siteConfig

describe('the bar over the marketing pages', () => {
  it("carries the starter's name, not the sample product's brand", () => {
    render(<SiteHeader />)
    const home = screen.getByRole('link', { name: siteConfig.name })
    expect(home).toHaveAttribute('href', '/')
    expect(home).toHaveTextContent(siteConfig.name)
    expect(home).not.toHaveTextContent(siteConfig.brand)
  })

  it('leads to the parts of the landing page and to the repository', () => {
    render(<SiteHeader />)
    expect(
      screen.getAllByRole('link').map((link) => link.getAttribute('href'))
    ).toEqual(['/', '/#handles', '/#engineers', siteConfig.repoUrl])
  })

  it('adds the way to the author on the public demo, at every width', () => {
    demo.on = true
    render(<SiteHeader />)
    const link = screen.getByRole('link', { name: `Work with ${author.name}` })
    expect(link).toHaveAttribute('href', '/#author')
    // Never hidden on a phone, where the other links of the bar are
    expect(link.className).not.toMatch(/\bhidden\b/)
  })
})

describe('the foot of the marketing pages', () => {
  it('names the author on the public demo only', () => {
    const { unmount } = render(<SiteFooter />)
    expect(screen.queryByText(/Built by/)).toBeNull()
    unmount()

    demo.on = true
    render(<SiteFooter />)
    expect(screen.getByRole('link', { name: author.name })).toHaveAttribute(
      'href',
      author.url
    )
  })
})
