import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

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
        name: 'A Next.js starter for fintech products',
      })
    ).toBeVisible()
    expect(screen.queryByText(/^Version \d/)).toBeNull()
  })

  it('shows the product at work in a film, in demo mode and out of it', () => {
    for (const on of [false, true]) {
      demo.on = on
      const { unmount } = render(<HomePage />)
      expect(screen.getByLabelText('The demo at work').tagName).toBe('VIDEO')
      unmount()
    }
  })

  it('leads on the public demo with a way into the demo, then the way to its author', () => {
    demo.on = true
    render(<HomePage />)
    const links = within(hero()).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual([
      'Try the demo',
      `Work with ${author.name}`,
    ])
    expect(links[0]).toHaveAttribute('href', '/demo')
    // The second leads to the card further down this page
    expect(links[1]).toHaveAttribute('href', '#author')
    expect(document.getElementById('author')).not.toBeNull()
  })

  it('says on its first screen who built it, in the words of siteConfig', () => {
    demo.on = true
    render(<HomePage />)
    const first = within(hero())
    expect(first.getByText(`Built by ${author.name}`)).toBeVisible()
    expect(
      first.getByText(new RegExp(author.byline.slice(0, 40)))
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
    ).toEqual(['What it handles', author.pitch, 'For engineers'])
    // What works and what does not are inside the part for engineers
    const engineers = screen
      .getByRole('heading', { level: 2, name: 'For engineers' })
      .closest('section')!
    expect(
      within(engineers)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent)
    ).toEqual([
      'Held by the database, not only by the code',
      'What works today',
      'Not built yet',
    ])
  })

  it('names on the public demo who built it, what they have done and how to reach them', () => {
    demo.on = true
    render(<HomePage />)
    const card = within(
      screen.getByRole('heading', { name: author.pitch }).closest('section')!
    )
    for (const paragraph of author.about) {
      expect(card.getByText(paragraph)).toBeVisible()
    }
    for (const line of author.helps) {
      expect(card.getByText(line)).toBeVisible()
    }
    expect(card.getByText(author.stack)).toBeVisible()
    expect(card.getByRole('link', { name: 'Book a call' })).toHaveAttribute(
      'href',
      author.callUrl
    )
    expect(
      card.getByRole('link', { name: 'Message on LinkedIn' })
    ).toHaveAttribute('href', author.linkedinUrl)
    expect(card.getByRole('link', { name: author.email })).toHaveAttribute(
      'href',
      `mailto:${author.email}`
    )
    const site = card.getByRole('link', { name: 'salex.pro' })
    expect(site).toHaveAttribute('href', author.url)
    // With the referrer, so the author's site sees a visit from here
    expect(site).not.toHaveAttribute('rel')
    expect(site).not.toHaveAttribute('target')
  })

  it('ends on the public demo with the offer once more, and the way back to it', () => {
    demo.on = true
    render(<HomePage />)
    const end = screen.getByRole('region', { name: `Work with ${author.name}` })
    // The last part of the page
    const sections = [...document.querySelectorAll('section')]
    expect(sections.at(-1)).toBe(end)
    expect(within(end).getByText(author.pitch)).toBeVisible()
    expect(
      within(end).getByRole('link', { name: 'Book a call' })
    ).toHaveAttribute('href', author.callUrl)
    expect(
      within(end).getByRole('link', { name: 'How I can help' })
    ).toHaveAttribute('href', '#author')
  })

  it('is the starter alone outside demo mode: no demo, no author, the repository first', () => {
    const { container } = render(<HomePage />)
    expect(screen.queryByRole('link', { name: 'Try the demo' })).toBeNull()
    expect(container.querySelector('a[href="/demo"]')).toBeNull()
    // A clone has an author of its own
    expect(screen.queryByText(/Built by/)).toBeNull()
    expect(
      screen.queryByText(new RegExp(`Work with ${author.name}`))
    ).toBeNull()
    expect(screen.queryByRole('link', { name: 'Book a call' })).toBeNull()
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
