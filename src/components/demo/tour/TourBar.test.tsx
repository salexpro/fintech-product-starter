import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Tour, TourPayment } from '~domain/demo/tour'
import { ApiError } from '~lib/api/errors'
import { clearTourMark, readTourMark, writeTourMark } from '~lib/demo/tour-mark'

interface Middleware {
  onResponse(input: { request: { method: string }; schemaPath: string }): void
}
const read = vi.hoisted(() => vi.fn())
const post = vi.hoisted(() => vi.fn())
const goTo = vi.hoisted(() => vi.fn())
const route = vi.hoisted(() => ({ pathname: '/app/withdraw' }))
const middlewares = vi.hoisted(() => new Set<unknown>())

vi.mock('~lib/api/client', () => ({
  $api: {
    queryOptions: () => ({
      queryKey: ['get', '/api/demo/tour'],
      queryFn: () => read(),
    }),
  },
  api: {
    POST: post,
    use: (middleware: unknown) => middlewares.add(middleware),
    eject: (middleware: unknown) => middlewares.delete(middleware),
  },
}))
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }))
vi.mock('../navigate', () => ({ goTo }))

import { TourBar } from './TourBar'

const PAYMENT: TourPayment = {
  transferId: 't1',
  holdId: 'h1',
  stage: 'held',
  toExchange: true,
  twoPeople: false,
  request: null,
  changedAt: '2026-12-24T10:00:00.000Z',
  late: false,
}
const tour = (
  payment: Partial<TourPayment> | null,
  more: Partial<Omit<Tour, 'payment'>> = {}
): Tour => ({
  payment: payment && { ...PAYMENT, ...payment },
  viewer: 'jordan',
  reached: 'send',
  paused: false,
  obstacle: null,
  ...more,
})

const startedAt = new Date('2026-12-24T10:00:00.000Z')

/** Shows the bar as the server rendered it, on this page. */
function show(initial: Tour, pathname: string) {
  route.pathname = pathname
  read.mockResolvedValue({ tour: initial })
  writeTourMark({ startedAt, reached: initial.reached })
  const view = render(<TourBar initial={initial} />)
  return {
    ...view,
    /** The router opened another page: the bar stays. */
    open: (path: string) => {
      route.pathname = path
      view.rerender(<TourBar initial={initial} />)
    },
  }
}

const bar = () =>
  screen.queryByRole('complementary', { name: 'Tour of the demo' })

beforeEach(() => {
  read.mockReset()
  post.mockReset()
  post.mockResolvedValue({
    data: { persona: 'riley', name: 'x', signedInAt: startedAt.toISOString() },
  })
  goTo.mockReset()
  middlewares.clear()
  clearTourMark()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the bar of the tour', () => {
  it('says which step this is, who the visitor is, and what to press in bold', () => {
    show(tour(null), '/app/withdraw')
    expect(bar()).toHaveTextContent('Step 1 of 4')
    expect(bar()).toHaveTextContent('You are Jordan, a customer')
    for (const name of ['To an address', '25.00', 'Watched wallet', 'Send']) {
      expect(screen.getByText(name).tagName, name).toBe('STRONG')
    }
    // What to press is on the page, so the only button is the way out
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('goes on as the next person, at the hold of the payment the visitor made', async () => {
    const user = userEvent.setup()
    show(tour({}), '/app/transfers/t1')
    expect(bar()).toHaveTextContent('Step 1 of 4 done')
    await user.click(
      screen.getByRole('button', { name: 'Next: decide as staff' })
    )
    expect(post).toHaveBeenCalledWith('/api/demo/sign-in', {
      body: { persona: 'riley' },
    })
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/ops/holds/h1'))
  })

  it('has Jordan sign in again when the money is spent, on the form itself', async () => {
    const user = userEvent.setup()
    show(tour(null, { obstacle: 'balance' }), '/app/withdraw')
    expect(bar()).toHaveTextContent('Step 1 of 4')
    expect(bar()).not.toHaveTextContent('Watched wallet')
    await user.click(screen.getByRole('button', { name: 'Continue as Jordan' }))
    expect(post).toHaveBeenCalledWith('/api/demo/sign-in', {
      body: { persona: 'jordan' },
    })
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/app/withdraw'))
  })

  it('offers the two ways on when no more can be sent today', () => {
    show(tour(null, { obstacle: 'limit' }), '/app/withdraw')
    expect(bar()).toHaveTextContent(/the tour is open again tomorrow/)
    expect(bar()).not.toHaveTextContent('Step 1 of 4 done')
    // As Riley, since Jordan cannot open the console
    expect(
      screen.getByRole('button', { name: 'What else needs attention' })
    ).toBeEnabled()
    expect(screen.getByRole('link', { name: 'Talk to Alex' })).toHaveAttribute(
      'href',
      '/#author'
    )
  })

  it('has a way out where the wait is a long one, and still waits', () => {
    const waits = tour(
      { stage: 'leaving', late: true },
      { viewer: 'riley', reached: 'book' }
    )
    show(waits, '/ops/transfers/t1')
    expect(bar()).toHaveTextContent('Step 4 of 4')
    expect(bar()).not.toHaveTextContent('done')
    expect(bar()).toHaveTextContent('This takes longer than usual.')
    expect(
      screen.getByRole('link', { name: 'What else needs attention' })
    ).toHaveAttribute('href', '/ops')
    expect(readTourMark(document.cookie)).not.toBeNull()
  })

  it('says why, in the server words, when that is refused, and stays', async () => {
    post.mockRejectedValue(
      new ApiError(429, {
        type: 'about:blank',
        title: '',
        status: 429,
        code: 'RATE_LIMITED',
        detail: 'Too many requests. Wait a moment and try again.',
      })
    )
    const user = userEvent.setup()
    show(tour({}), '/app/transfers/t1')
    await user.click(
      screen.getByRole('button', { name: 'Next: decide as staff' })
    )
    expect(
      await screen.findByText('Too many requests. Wait a moment and try again.')
    ).toBeVisible()
    expect(goTo).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: 'Next: decide as staff' })
    ).toBeEnabled()
  })

  it('opens the next step of the same person by a plain link', () => {
    show(tour({ stage: 'telling' }, { viewer: 'riley' }), '/ops/holds/h1')
    expect(
      screen.getByRole('link', { name: 'Next: see who was told' })
    ).toHaveAttribute('href', '/ops/travel-rule/t1')
  })

  it('reads changes out politely, and stays at the top under the dialogs', () => {
    show(tour(null), '/app/withdraw')
    expect(screen.getByText(/^Choose/)).toHaveAttribute('aria-live', 'polite')
    expect(bar()!.className).toMatch(/\bsticky\b/)
    expect(bar()!.className).toMatch(/\btop-0\b/)
    expect(bar()!.className).toMatch(/\bz-40\b/)
  })

  it.each(['/demo', '/sign-in', '/application'])(
    'is not on %s, where nobody is in the app',
    (pathname) => {
      show(tour(null), pathname)
      expect(bar()).toBeNull()
    }
  )
})

describe('leaving the tour', () => {
  it('ends it at any step, for every page and every tab', async () => {
    const user = userEvent.setup()
    const { open } = show(tour({}), '/app/transfers/t1')
    await user.click(screen.getByRole('button', { name: 'Leave the tour' }))
    expect(bar()).toBeNull()
    expect(readTourMark(document.cookie)).toBeNull()
    open('/app')
    expect(bar()).toBeNull()
    // Nothing is asked for a tour that is over
    expect(read).not.toHaveBeenCalled()
  })

  it('is still over when the visitor goes back to a page of before', async () => {
    const user = userEvent.setup()
    const initial = tour({})
    const { unmount } = show(initial, '/app/transfers/t1')
    await user.click(screen.getByRole('button', { name: 'Leave the tour' }))
    // The demo page has no bar. Back shows the page before as the router
    // kept it, with what the server said of the tour then
    unmount()
    render(<TourBar initial={initial} />)
    expect(bar()).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('has two ways on from the end, and both end it', async () => {
    const user = userEvent.setup()
    show(
      tour({ stage: 'left' }, { viewer: 'riley', reached: 'book' }),
      '/ops/transfers/t1'
    )
    expect(bar()).toHaveTextContent(
      'That was one payment: stopped, decided, sent and booked.'
    )
    expect(
      screen.getByRole('link', { name: 'What else needs attention' })
    ).toHaveAttribute('href', '/ops')
    const author = screen.getByRole('link', { name: 'Talk to Alex' })
    expect(author).toHaveAttribute('href', '/#author')
    author.addEventListener('click', (event) => event.preventDefault())
    await user.click(author)
    expect(bar()).toBeNull()
    expect(readTourMark(document.cookie)).toBeNull()
  })

  it('goes with the tour that was left in another tab', async () => {
    const { open } = show(tour({}), '/app/transfers/t1')
    read.mockResolvedValue({ tour: null })
    open('/app')
    await waitFor(() => expect(bar()).toBeNull())
  })
})

describe('what the bar asks, and when', () => {
  it('asks nothing on the page the server rendered, while the visitor has something to do', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    show(tour({}, { viewer: 'riley' }), '/ops/holds/h1')
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(read).not.toHaveBeenCalled()
  })

  it('asks every two seconds while the payment moves, and says when a step is done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const moving = tour(
      { stage: 'telling', changedAt: new Date().toISOString() },
      { viewer: 'riley', reached: 'tell' }
    )
    show(moving, '/ops/travel-rule/t1')
    expect(bar()).toHaveTextContent(/It answers within half a minute/)
    read.mockResolvedValue({
      tour: { ...moving, payment: { ...moving.payment!, stage: 'leaving' } },
    })
    await act(() => vi.advanceTimersByTimeAsync(2_100))
    expect(read).toHaveBeenCalledTimes(1)
    expect(bar()).toHaveTextContent('Step 3 of 4 done')
    expect(
      screen.getByRole('link', { name: 'Next: follow the money' })
    ).toHaveAttribute('href', '/ops/transfers/t1')
  })

  it('asks after a write of this page, and not after the demo signed someone in', async () => {
    show(tour({}, { viewer: 'riley' }), '/ops/holds/h1')
    expect(middlewares.size).toBe(1)
    const [middleware] = [...middlewares] as Middleware[]
    const wrote = (method: string, schemaPath: string) =>
      act(async () => {
        middleware.onResponse({ request: { method }, schemaPath })
      })
    await wrote('GET', '/api/ops/v1/holds/{holdId}')
    await wrote('POST', '/api/demo/sign-in')
    expect(read).not.toHaveBeenCalled()
    await wrote('POST', '/api/ops/v1/holds/{holdId}/release')
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  })

  it('asks when the visitor opens another page, and keeps the furthest step', async () => {
    const at = tour({ stage: 'leaving' }, { viewer: 'riley', reached: 'tell' })
    const { open } = show(at, '/ops/travel-rule/t1')
    open('/ops/transfers/t1')
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    expect(readTourMark(document.cookie)?.reached).toBe('book')
    // Off the way, the bar leads back to where they were
    open('/ops/alerts')
    expect(bar()).toHaveTextContent('Step 4 of 4')
    expect(
      screen.getByRole('link', { name: 'Open your payment' })
    ).toHaveAttribute('href', '/ops/transfers/t1')
  })
})

describe('a page of the person before', () => {
  it('says that another tab went on as somebody else, and opens the step here', async () => {
    const user = userEvent.setup()
    const initial = tour({})
    const { open } = show(initial, '/app/transfers/t1')
    read.mockResolvedValue({ tour: { ...initial, viewer: 'riley' } })
    open('/app')
    expect(
      await screen.findByText(/You went on as somebody else in another tab/)
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Continue here' }))
    expect(goTo).toHaveBeenCalledWith('/ops/holds/h1')
    expect(post).not.toHaveBeenCalled()
  })
})

describe('taking the visitor to what a step is about', () => {
  const scrollIntoView = vi.fn()

  /** A page with the button of the step, this far down. */
  function page(top: number) {
    const main = document.createElement('main')
    main.id = 'main'
    const button = document.createElement('button')
    button.textContent = 'Release'
    button.getBoundingClientRect = () => new DOMRect(0, top, 100, 40)
    button.scrollIntoView = scrollIntoView
    return { main, button }
  }

  beforeEach(() => {
    scrollIntoView.mockReset()
    window.innerHeight = 800
  })
  afterEach(() => document.getElementById('main')?.remove())

  const atTheHold = () => show(tour({}, { viewer: 'riley' }), '/ops/holds/h1')

  it('scrolls to a button that is out of sight, once the page has it', async () => {
    const { main, button } = page(1_318)
    document.body.append(main)
    atTheHold()
    expect(scrollIntoView).not.toHaveBeenCalled()
    main.append(button)
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce())
  })

  it('finds the button that says how much, and not a heading that starts the same', () => {
    const { main, button } = page(1_318)
    button.textContent = 'Release 25.00 ACUSD'
    const heading = document.createElement('h2')
    heading.textContent = 'Release or reject'
    heading.scrollIntoView = vi.fn()
    main.append(heading, button)
    document.body.append(main)
    atTheHold()
    expect(scrollIntoView).toHaveBeenCalledOnce()
    expect(heading.scrollIntoView).not.toHaveBeenCalled()
  })

  it('leaves the page where it is when the button is in sight', () => {
    const { main, button } = page(500)
    main.append(button)
    document.body.append(main)
    atTheHold()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('does not pull the page away from a visitor who has scrolled', async () => {
    const { main, button } = page(1_318)
    document.body.append(main)
    atTheHold()
    window.dispatchEvent(new Event('wheel'))
    main.append(button)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})
