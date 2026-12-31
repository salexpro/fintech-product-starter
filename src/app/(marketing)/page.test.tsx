import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { SIDES } from '~components/marketing/Screens'
import { siteConfig } from '~lib/site'

import HomePage from './page'

beforeEach(() => {
  demo.on = false
})

const { author } = siteConfig

/** The part of the page around a heading or a line of its text. */
const hero = () => screen.getByRole('heading', { level: 1 }).closest('section')!

describe('the landing page', () => {
  it('opens with the headline, and no version number above it', () => {
    render(<HomePage />)
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'A head start for fintech products',
      })
    ).toBeVisible()
    expect(screen.queryByText(/^Version \d/)).toBeNull()
  })

  it('sells it on the first screen, and says right below that the vendors are simulated', () => {
    render(<HomePage />)
    expect(
      within(hero()).getByText(
        /the hard part already built: what happens when a payment goes wrong\./
      )
    ).toBeVisible()
    expect(
      screen.getAllByText(/vendors are simulated until you connect yours/)
    ).toHaveLength(1)
  })

  it('shows the product at work in a film, in demo mode and out of it', () => {
    for (const on of [false, true]) {
      demo.on = on
      const { unmount } = render(<HomePage />)
      expect(screen.getByLabelText('The demo at work').tagName).toBe('VIDEO')
      unmount()
    }
  })

  it('leads on the public demo with a way into the demo, then what it handles and its author', () => {
    demo.on = true
    render(<HomePage />)
    const links = within(hero()).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual([
      'Try the demo',
      'See what it handles',
      `Built by ${author.name}`,
    ])
    expect(links[0]).toHaveAttribute('href', '/demo')
    expect(links[1]).toHaveAttribute('href', '#handles')
    // The last leads to the card further down this page
    expect(links[2]).toHaveAttribute('href', '#author')
    expect(document.getElementById('author')).not.toBeNull()
  })

  it('says on its first screen who built it, in the words of siteConfig', () => {
    demo.on = true
    render(<HomePage />)
    const first = within(hero())
    expect(first.getByText(`Built by ${author.name}`)).toBeVisible()
    expect(
      first.getByText(author.byline.slice(0, 40), { exact: false })
    ).toBeVisible()
    // Not the line for someone who would clone it: that is further down
    expect(first.queryByText(/MIT licensed/)).toBeNull()
  })

  it('goes from plain words to the author, then to engineers', () => {
    demo.on = true
    render(<HomePage />)
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent)
    ).toEqual([
      ...SIDES.map(({ title }) => title),
      'What it handles',
      `Built by ${author.name}`,
      'For engineers',
    ])
    // The decisions and the gaps are inside the part for engineers
    const engineers = screen
      .getByRole('heading', { level: 2, name: 'For engineers' })
      .closest('section')!
    expect(
      within(engineers)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent)
    ).toEqual([
      'Postgres or TigerBeetle for the ledger',
      'Got ten minutes? Check these five files',
      'The rest',
      'Not built yet',
    ])
  })

  it('names on the public demo who built it, what they have done and how to reach them', () => {
    demo.on = true
    render(<HomePage />)
    const card = within(
      screen
        .getByRole('heading', { name: `Built by ${author.name}` })
        .closest('section')!
    )
    for (const paragraph of author.about) {
      expect(card.getByText(paragraph)).toBeVisible()
    }
    for (const line of author.helps) {
      expect(card.getByText(line)).toBeVisible()
    }
    expect(card.getByText(author.stack)).toBeVisible()
    expect(card.getByRole('link', { name: 'Email me' })).toHaveAttribute(
      'href',
      `mailto:${author.email}`
    )
    expect(card.getByRole('link', { name: 'LinkedIn' })).toHaveAttribute(
      'href',
      author.linkedinUrl
    )
    expect(card.getByRole('link', { name: author.email })).toHaveAttribute(
      'href',
      `mailto:${author.email}`
    )
    expect(
      card.getByRole('link', { name: 'pick a time for a call' })
    ).toHaveAttribute('href', author.callUrl)
    const site = card.getByRole('link', {
      name: author.url.replace('https://', ''),
    })
    expect(site).toHaveAttribute('href', author.url)
    // With the referrer, so the author's site sees a visit from here
    expect(site).not.toHaveAttribute('rel')
    expect(site).not.toHaveAttribute('target')
  })

  it('is the starter alone outside demo mode: no demo, no author, the repository first', () => {
    const { container } = render(<HomePage />)
    expect(screen.queryByRole('link', { name: 'Try the demo' })).toBeNull()
    expect(container.querySelector('a[href="/demo"]')).toBeNull()
    // A clone has an author of its own
    expect(screen.queryByText(/Built by/)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Email me' })).toBeNull()
    expect(container.querySelector('#author')).toBeNull()
    const links = within(hero()).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual([
      'View on GitHub',
      'See what it handles',
    ])
    // The primary button, not an outline one
    expect(links[0].className).toMatch(/\bbg-brand\b/)
    expect(within(hero()).getByText(/MIT licensed/)).toBeVisible()
  })
})
