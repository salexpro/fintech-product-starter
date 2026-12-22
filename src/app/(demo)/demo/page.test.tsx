import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import { ApiError } from '~lib/api/errors'
import { siteConfig } from '~lib/site'

const state = vi.hoisted(() => ({
  demo: true,
  access: { status: 'signed_out' } as Record<string, unknown>,
}))
const post = vi.hoisted(() => vi.fn())
const goTo = vi.hoisted(() => vi.fn())

vi.mock('~server/demo/mode', () => ({ demoMode: () => state.demo }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => state.access,
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))
vi.mock('~lib/api/client', () => ({ api: { POST: post } }))
vi.mock('~components/demo/navigate', () => ({ goTo }))

import { TOUR_TITLE } from '~components/demo/tour'
import {
  NEW_CUSTOMER_LINE,
  BEFORE_ONBOARDING_LINE,
  SIGNED_OUT_LINE,
} from '~components/demo/landing'

import DemoPage, { metadata } from './page'

const persona = (key: string) => PERSONAS.find((p) => p.key === key)!

const signedInAs = (key: string) => {
  const { id, name, email, roles } = persona(key)
  state.access = {
    status: 'ready',
    session: { user: { id, name, email, twoFactorEnabled: true } },
    roles: [...roles],
    permissions: [],
  }
}

async function renderPage(query: Record<string, string> = {}) {
  render(await DemoPage({ searchParams: Promise.resolve(query) }))
}

const section = (name: string) =>
  screen.getByRole('region', { name: new RegExp(`^${name}$`) })

const refusal = (code: string, detail: string) =>
  new ApiError(429, {
    type: 'about:blank',
    title: 'Too Many Requests',
    status: 429,
    code,
    detail,
  })

beforeEach(() => {
  state.demo = true
  state.access = { status: 'signed_out' }
  post.mockReset()
  post.mockResolvedValue({ data: {} })
  goTo.mockReset()
})

describe('the demo page', () => {
  it('is not there outside demo mode', async () => {
    state.demo = false
    await expect(
      DemoPage({ searchParams: Promise.resolve({}) })
    ).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('is kept out of search results', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false })
  })

  it('lists the customers and the staff, each with who they are and one button', async () => {
    await renderPage()
    const groups = {
      Customers: ['jordan', 'sam', 'dana'],
      Staff: ['riley', 'morgan', 'avery'],
    }
    for (const [group, keys] of Object.entries(groups)) {
      const list = section(group)
      for (const key of keys) {
        const { name, about, startsWith } = persona(key)
        const card = within(list).getByRole('heading', { name }).closest('li')!
        expect(card).toHaveTextContent(about)
        expect(card).toHaveTextContent(startsWith)
        const first = name.split(' ')[0]
        expect(within(card as HTMLElement).getAllByRole('button')).toHaveLength(
          1
        )
        expect(
          within(card as HTMLElement).getByRole('button', {
            name: `Continue as ${first}`,
          })
        ).toBeVisible()
      }
    }
    expect(
      within(section('Customers')).getByRole('heading', {
        name: 'Start as a new customer',
      })
    ).toBeVisible()
    expect(
      within(section('Staff')).queryByRole('heading', {
        name: 'Start as a new customer',
      })
    ).toBeNull()
  })

  it('sends someone who wants onboarding or an authenticator to a new customer, not to Sam', async () => {
    await renderPage()
    const customers = section('Customers')
    const card = (name: string) =>
      within(customers).getByRole('heading', { name }).closest('li')!
    expect(card('Sam Patel')).toHaveTextContent(BEFORE_ONBOARDING_LINE)
    expect(card('Jordan Lee')).not.toHaveTextContent(BEFORE_ONBOARDING_LINE)
    expect(card('Start as a new customer')).toHaveTextContent(NEW_CUSTOMER_LINE)
    expect(BEFORE_ONBOARDING_LINE).toMatch(/onboarding/)
    expect(BEFORE_ONBOARDING_LINE).toMatch(/authenticator app/)
    expect(NEW_CUSTOMER_LINE).toMatch(/Go through onboarding/)
    expect(NEW_CUSTOMER_LINE).toMatch(/under Security/)
    // Sam is what a customer sees before onboarding, not a way through it
    expect(card('Sam Patel')).toHaveTextContent(/before onboarding/)
    expect(card('Sam Patel')).not.toHaveTextContent(/ready for onboarding/)
    // And no step of the tour asks for it
    expect(section(TOUR_TITLE)).not.toHaveTextContent(
      /authenticator app|set up/i
    )
  })

  it('puts the tour first, before the people, and says the people are shared', async () => {
    await renderPage()
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent)
    ).toEqual([TOUR_TITLE, 'Customers', 'Staff'])
    expect(
      screen.getByText(
        /Other visitors use the same people, so you may see moves that are not yours\./
      )
    ).toBeVisible()
    // No promise the shared people cannot keep
    expect(screen.queryByText(/nothing you do reaches anyone/)).toBeNull()
  })

  it('says of the staff that what they start with is shared, and may be decided already', async () => {
    await renderPage()
    expect(section('Staff')).toHaveTextContent(
      'What each of them starts with is shared by every visitor, so an earlier one may have decided it already. The tour brings a hold of your own.'
    )
    expect(section('Customers')).not.toHaveTextContent(/decided it already/)
  })

  it('has a tour, each step naming who does it and linking to the screen', async () => {
    await renderPage()
    const tour = section(TOUR_TITLE)
    const list = within(tour).getAllByRole('list')[0]
    expect(list.tagName).toBe('OL')
    const steps = within(list).getAllByRole('listitem')
    expect(steps).toHaveLength(4)
    expect(steps[0]).toHaveTextContent('Jordan: You are a customer')
    expect(steps[0]).toHaveTextContent('If Jordan has less than 25.00 ACUSD')
    const links = [
      ['Withdraw, as Jordan', '/app/withdraw'],
      ['Holds, as Riley', '/ops/holds'],
      ['Travel Rule, as Riley', '/ops/travel-rule'],
      ['Transfers in ops, as Riley', '/ops/transfers'],
    ]
    for (const [index, [name, href]] of links.entries()) {
      expect(within(steps[index]).getByRole('link', { name })).toHaveAttribute(
        'href',
        href
      )
    }
  })

  it('lists more to try under the tour, each with who does it and its links', async () => {
    await renderPage()
    const more = screen.getByRole('list', { name: 'More to try' })
    const items = within(more).getAllByRole('listitem')
    expect(items).toHaveLength(5)
    expect(items[0]).toHaveTextContent('Morgan')
    expect(
      within(items[0]).getByRole('link', { name: 'Reconciliation, as Morgan' })
    ).toHaveAttribute('href', '/ops/reconciliation')
    expect(
      within(items[3])
        .getAllByRole('link')
        .map((link) => link.textContent)
    ).toEqual(['Deposit, as Jordan', 'Trade, as Jordan', 'Convert, as Jordan'])
  })

  it('starts a customer of their own from the link of the business application', async () => {
    signedInAs('jordan')
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByRole('link', { name: 'Start as a business' }))
    expect(post).toHaveBeenCalledWith('/api/demo/visitors')
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/app/business'))
  })

  it('ends with who built it and the way to them, for a visitor back between people', async () => {
    await renderPage()
    const { author } = siteConfig
    const strip = screen.getByRole('region', {
      name: `Built by ${author.name}`,
    })
    expect(within(strip).getByText(author.about[0])).toBeVisible()
    expect(
      within(strip).getByRole('link', { name: 'Book a call' })
    ).toHaveAttribute('href', author.callUrl)
    // The card on the landing page, from another page
    expect(
      within(strip).getByRole('link', { name: 'How I can help' })
    ).toHaveAttribute('href', '/#author')
  })

  it('signs in as the person picked and opens their home', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByRole('button', { name: 'Continue as Riley' }))
    expect(post).toHaveBeenCalledWith('/api/demo/sign-in', {
      body: { persona: 'riley' },
    })
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/ops'))
  })

  it('starts a new customer at onboarding', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(
      screen.getByRole('button', { name: 'Start as a new customer' })
    )
    expect(post).toHaveBeenCalledWith('/api/demo/visitors')
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/app/onboarding'))
  })

  it('starts a business as a new customer, at the business application', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(
      screen.getByRole('button', { name: 'Start as a business' })
    )
    expect(post).toHaveBeenCalledWith('/api/demo/visitors')
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/app/business'))
  })

  it('says why, in the server words, when starting a new customer is refused', async () => {
    const detail =
      'You have started 5 new customers today, which is as many as one address can. Continue as one of the demo people, or start another tomorrow.'
    post.mockRejectedValue(refusal('DEMO_VISITOR_LIMIT', detail))
    const user = userEvent.setup()
    await renderPage()
    await user.click(
      screen.getByRole('button', { name: 'Start as a new customer' })
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(detail)
    expect(goTo).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: 'Start as a new customer' })
    ).toBeEnabled()
  })

  it('switches person for a tour step, then opens its screen', async () => {
    signedInAs('jordan')
    const user = userEvent.setup()
    await renderPage()
    const tour = section(TOUR_TITLE)
    // Jordan's steps are plain links
    expect(
      within(tour).getAllByRole('link', { name: 'Withdraw' })[0]
    ).toHaveAttribute('href', '/app/withdraw')
    await user.click(
      within(tour).getByRole('link', { name: 'Holds, as Riley' })
    )
    expect(post).toHaveBeenCalledWith('/api/demo/sign-in', {
      body: { persona: 'riley' },
    })
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/ops/holds'))
  })

  it('says who is signed in, and offers to carry on or switch', async () => {
    signedInAs('jordan')
    await renderPage()
    expect(screen.getByText(/You are signed in as/)).toHaveTextContent(
      'You are signed in as Jordan Lee. Carry on, or pick someone else below to switch.'
    )
    const carryOn = screen.getAllByRole('link', { name: 'Carry on as Jordan' })
    expect(carryOn.length).toBeGreaterThan(0)
    for (const link of carryOn) expect(link).toHaveAttribute('href', '/app')
    // Everyone else is a switch
    expect(
      screen.queryByRole('button', { name: 'Continue as Jordan' })
    ).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Continue as Morgan' })
    ).toBeVisible()
  })

  it('names a visitor who started as a new customer', async () => {
    state.access = {
      status: 'ready',
      session: {
        user: {
          id: 'visitor_0000000000000001',
          name: 'Visitor 4821',
          email: 'visitor-0000000000000001@example.org',
          twoFactorEnabled: false,
        },
      },
      roles: ['customer'],
      permissions: [],
    }
    await renderPage()
    expect(screen.getByText(/You are signed in as/)).toHaveTextContent(
      'You are signed in as Visitor 4821.'
    )
    expect(
      screen.getByRole('link', { name: 'Carry on as Visitor' })
    ).toHaveAttribute('href', '/app')
  })

  it('says the demo starts fresh every night to someone a page sent here', async () => {
    await renderPage({ next: '/ops/holds' })
    expect(screen.getByText(SIGNED_OUT_LINE)).toBeVisible()
  })

  it('takes someone a page sent here back where they were going, when the person they pick can see it', async () => {
    const user = userEvent.setup()
    await renderPage({ next: '/ops/holds' })
    await user.click(screen.getByRole('button', { name: 'Continue as Riley' }))
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/ops/holds'))

    goTo.mockReset()
    await user.click(screen.getByRole('button', { name: 'Continue as Jordan' }))
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/app'))
  })

  it('says nothing of a reset to someone who came on their own', async () => {
    await renderPage()
    expect(screen.queryByText(SIGNED_OUT_LINE)).toBeNull()
  })

  it('never follows a next that leads off the product', async () => {
    const user = userEvent.setup()
    await renderPage({ next: 'https://elsewhere.example.org/ops' })
    await user.click(screen.getByRole('button', { name: 'Continue as Riley' }))
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/ops'))
  })
})
