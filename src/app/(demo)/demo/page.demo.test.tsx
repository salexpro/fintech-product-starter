import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import type { Tour, TourPayment } from '~domain/demo/tour'
import { ApiError } from '~lib/api/errors'
import { clearTourMark, readTourMark } from '~lib/demo/tour-mark'
import { siteConfig } from '~lib/site'
import type { OwnVisitor } from '~server/demo/own-visitors'

const state = vi.hoisted(() => ({
  demo: true,
  access: { status: 'signed_out' } as Record<string, unknown>,
  tour: null as unknown,
  visitors: [] as OwnVisitor[],
}))
const post = vi.hoisted(() => vi.fn())
const goTo = vi.hoisted(() => vi.fn())

vi.mock('~server/demo/mode', () => ({ demoMode: () => state.demo }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => state.access,
}))
vi.mock('~server/demo/tour', () => ({ pageTour: async () => state.tour }))
vi.mock('~server/demo/own-visitors', () => ({
  pageVisitors: async () => state.visitors,
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))
vi.mock('~lib/api/client', () => ({ api: { POST: post } }))
vi.mock('~components/demo/navigate', () => ({ goTo }))

import { TOUR_CARDS, TOUR_TITLE } from '~components/demo/tour/steps'
import {
  GOOD_FOR,
  NEW_BUSINESS_LINE,
  NEW_CUSTOMER_LINE,
  OWN_BUSINESS_LINE,
  OWN_CUSTOMER_LINE,
  SIGNED_OUT_LINE,
} from '~components/demo/landing'

import DemoPage, { metadata } from './page.demo'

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

const SIGNED_IN_AT = '2026-12-24T10:00:00.000Z'

/** A tour that is on, with the visitor's payment this far. */
const tourAt = (
  stage: TourPayment['stage'],
  more: Partial<Omit<Tour, 'payment'>> = {}
): Tour => ({
  payment: {
    transferId: 't1',
    holdId: 'h1',
    stage,
    toExchange: true,
    twoPeople: false,
    request: null,
    changedAt: SIGNED_IN_AT,
    late: false,
  },
  viewer: 'jordan',
  reached: 'send',
  paused: false,
  obstacle: null,
  ...more,
})

beforeEach(() => {
  state.demo = true
  state.access = { status: 'signed_out' }
  state.tour = null
  state.visitors = []
  post.mockReset()
  post.mockResolvedValue({
    data: { persona: 'x', name: 'x', signedInAt: SIGNED_IN_AT },
  })
  goTo.mockReset()
  clearTourMark()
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

  it('lists the customers and the staff, each with a picture, what they are good for and one button', async () => {
    await renderPage()
    const groups = {
      Customers: ['jordan', 'sam', 'dana'],
      Staff: ['riley', 'morgan', 'avery'],
    } as const
    for (const [group, keys] of Object.entries(groups)) {
      const list = section(group)
      for (const key of keys) {
        const { name } = persona(key)
        const card = within(list).getByRole('heading', { name }).closest('li')!
        expect(card).toHaveTextContent(GOOD_FOR[key])
        const [first, last] = name.split(' ')
        expect(within(card).getByText(`${first[0]}${last[0]}`)).toBeVisible()
        expect(within(card).getAllByRole('button')).toHaveLength(1)
        expect(
          within(card).getByRole('button', { name: `Continue as ${first}` })
        ).toBeVisible()
      }
    }
    expect(
      within(section('Customers')).getByRole('heading', {
        name: 'A new customer',
      })
    ).toBeVisible()
    expect(
      within(section('Staff')).queryByRole('heading', {
        name: 'A new customer',
      })
    ).toBeNull()
  })

  it('puts what a visitor came to see first, with the one button of the page', async () => {
    await renderPage({ see: 'books' })
    const card = section("Your books don't match the bank's")
    const button = within(card).getByRole('button', {
      name: 'Continue as Morgan',
    })
    expect(button).toHaveClass('bg-brand')
    expect(
      card.compareDocumentPosition(section(TOUR_TITLE)) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: /Start the tour/ })
    ).not.toHaveClass('bg-brand')
    // Nobody was signed out: they have only just come
    expect(screen.queryByText(SIGNED_OUT_LINE)).toBeNull()
  })

  it('says what each start of a customer of your own is for', async () => {
    await renderPage()
    const card = (name: string) =>
      within(section('Customers')).getByRole('heading', { name }).closest('li')!
    expect(card('A new customer')).toHaveTextContent(NEW_CUSTOMER_LINE)
    expect(card('A new business')).toHaveTextContent(NEW_BUSINESS_LINE)
    // Sam is what a customer sees before a check, not a way through it
    expect(card('Sam Patel')).toHaveTextContent(/before the identity check/)
  })

  it('puts the tour first, then who built it, then the people, and says the people are shared', async () => {
    await renderPage()
    const { author } = siteConfig
    const order = [
      section(TOUR_TITLE),
      section(`Built by ${author.name}`),
      section('Or pick someone and look around'),
    ]
    for (const [index, after] of order.slice(1).entries()) {
      expect(
        order[index].compareDocumentPosition(after) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
    expect(
      screen.getByText(/other visitors use the same people\./)
    ).toBeVisible()
    // No promise the shared people cannot keep
    expect(screen.queryByText(/nothing you do reaches anyone/)).toBeNull()
  })

  it('has one primary button, and it starts the tour', async () => {
    await renderPage()
    const primary = [...document.querySelectorAll('button, a')].filter(
      (element) => /(^|\s)bg-brand(\s|$)/.test(element.className)
    )
    expect(primary.map((element) => element.textContent)).toEqual([
      'Start the tour',
    ])
  })

  it('says of the staff that what they start with is shared, and may be decided already', async () => {
    await renderPage()
    expect(section('Staff')).toHaveTextContent(
      'Every visitor shares them, so someone may have decided a case already.'
    )
    expect(section('Customers')).toHaveTextContent(
      'What one visitor does as them, the next one sees.'
    )
  })

  it('shows the four steps, with what is on the screen in bold', async () => {
    await renderPage()
    const steps = within(section(TOUR_TITLE)).getAllByRole('listitem')
    expect(
      steps.map((step) => within(step).getByRole('heading').textContent)
    ).toEqual(TOUR_CARDS.map(({ title }) => title))
    expect(within(steps[0]).getByText('Watched wallet').tagName).toBe('STRONG')
    expect(within(steps[1]).getByText('Release').tagName).toBe('STRONG')
  })

  it('starts the tour as Jordan at the form, from the moment the server signed the visitor in', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByRole('button', { name: 'Start the tour' }))
    expect(post).toHaveBeenCalledWith('/api/demo/sign-in', {
      body: { persona: 'jordan' },
    })
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/app/withdraw'))
    expect(readTourMark(document.cookie)).toEqual({
      startedAt: new Date(SIGNED_IN_AT),
      reached: 'send',
    })
  })

  it('starts no tour for someone who only picks a person', async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByRole('button', { name: 'Continue as Jordan' }))
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/app'))
    expect(readTourMark(document.cookie)).toBeNull()
  })

  it('carries on with a tour that is under way, as the person its step needs', async () => {
    signedInAs('jordan')
    state.tour = tourAt('held')
    const user = userEvent.setup()
    await renderPage()
    const tour = section(TOUR_TITLE)
    expect(tour).toHaveTextContent('You are at step 1 of 4.')
    await user.click(
      within(tour).getByRole('button', { name: 'Carry on with the tour' })
    )
    expect(post).toHaveBeenCalledWith('/api/demo/sign-in', {
      body: { persona: 'riley' },
    })
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/ops/holds/h1'))
    // The same tour goes on: nothing starts it again
    expect(readTourMark(document.cookie)).toBeNull()
  })

  it('carries on by a plain link when the visitor is that person already', async () => {
    signedInAs('riley')
    state.tour = tourAt('telling', { viewer: 'riley', reached: 'tell' })
    await renderPage()
    expect(
      screen.getByRole('link', { name: 'Carry on with the tour' })
    ).toHaveAttribute('href', '/ops/travel-rule/t1')
    expect(screen.getByRole('button', { name: 'Start again' })).toBeVisible()
  })

  it('offers the tour again to someone who has seen its end', async () => {
    signedInAs('riley')
    state.tour = tourAt('left', { viewer: 'riley', reached: 'book' })
    await renderPage()
    expect(
      screen.getByRole('button', { name: 'Take the tour again' })
    ).toBeVisible()
    expect(
      screen.queryByRole('link', { name: 'Carry on with the tour' })
    ).toBeNull()
  })

  it('says who built it, with the way to them', async () => {
    await renderPage()
    const { author } = siteConfig
    const strip = screen.getByRole('region', {
      name: `Built by ${author.name}`,
    })
    expect(within(strip).getByText(author.about[0])).toBeVisible()
    expect(
      within(strip).getByRole('link', { name: 'Email me' })
    ).toHaveAttribute('href', `mailto:${author.email}`)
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

  it('says who is signed in, and offers to carry on or switch', async () => {
    signedInAs('jordan')
    await renderPage()
    expect(screen.getByText(/You are signed in as/)).toHaveTextContent(
      'You are signed in as Jordan Lee. Carry on as Jordan, or pick somebody else.'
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
    state.visitors = [
      {
        id: 'visitor_0000000000000001',
        name: 'Visitor 4821',
        isBusiness: false,
      },
    ]
    await renderPage()
    expect(
      screen.getByRole('link', { name: 'Carry on as Visitor 4821' })
    ).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Continue as Visitor 4821' })
    ).toBeNull()
    expect(screen.getByText(/You are signed in as/)).toHaveTextContent(
      'You are signed in as Visitor 4821.'
    )
    expect(
      screen.getByRole('link', { name: 'Carry on as Visitor' })
    ).toHaveAttribute('href', '/app')
  })

  it('offers the way back to the customers this browser started, before everybody else', async () => {
    signedInAs('riley')
    state.visitors = [
      {
        id: 'visitor_0000000000000002',
        name: 'Visitor 1234',
        isBusiness: true,
      },
      {
        id: 'visitor_0000000000000001',
        name: 'Visitor 4821',
        isBusiness: false,
      },
    ]
    const user = userEvent.setup()
    await renderPage()
    const rows = within(section('Customers')).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent(OWN_BUSINESS_LINE)
    expect(rows[1]).toHaveTextContent(OWN_CUSTOMER_LINE)
    expect(
      within(rows[2]).getByRole('heading', { name: persona('jordan').name })
    ).toBeVisible()

    // Each opens on the page that says how the application stands
    for (const [name, id, path] of [
      ['Visitor 1234', 'visitor_0000000000000002', '/app/business'],
      ['Visitor 4821', 'visitor_0000000000000001', '/app/onboarding'],
    ]) {
      await user.click(
        screen.getByRole('button', { name: `Continue as ${name}` })
      )
      expect(post).toHaveBeenLastCalledWith('/api/demo/visitors/continue', {
        body: { visitor: id },
      })
      await waitFor(() => expect(goTo).toHaveBeenLastCalledWith(path))
    }
  })

  it('says why when that customer is gone, and stays', async () => {
    const detail =
      'This customer is not here any more. The demo starts fresh every night.'
    state.visitors = [
      {
        id: 'visitor_0000000000000001',
        name: 'Visitor 4821',
        isBusiness: false,
      },
    ]
    post.mockRejectedValue(refusal('NOT_FOUND', detail))
    const user = userEvent.setup()
    await renderPage()
    await user.click(
      screen.getByRole('button', { name: 'Continue as Visitor 4821' })
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(detail)
    expect(goTo).not.toHaveBeenCalled()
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
