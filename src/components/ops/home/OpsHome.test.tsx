import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { OpsHome, TodaySoFar } from './OpsHome'
import type { OpsMoney, OpsOverview } from './overview-query'

const NOW = new Date('2026-03-02T12:00:00.000Z')

const money: Required<OpsMoney> = {
  settled: {
    today: { in: '1250.00', out: '300.50' },
    yesterday: { in: '1000.00', out: '300.50' },
    days: Array.from({ length: 28 }, (_, index) => ({
      day: new Date(+NOW - (27 - index) * 86_400_000)
        .toISOString()
        .slice(0, 10),
      in: index === 27 ? '1250.00' : '10.00',
      out: index === 27 ? '300.50' : '0.00',
    })),
  },
  held: { now: '75.00', yesterday: '0.00' },
  difference: { now: '0.00', yesterday: '0.00', breaks: 0 },
}

const overview: OpsOverview = {
  holds: { open: 4, oldestAt: '2026-03-01T06:00:00.000Z' },
  approvals: { waiting: 1, oldestAt: '2026-03-02T10:00:00.000Z' },
  outbox: { dead: 0, oldestAt: null },
  emergencyStop: { on: false, changedAt: null },
}
const STOP_IS_ON = { on: true, changedAt: '2026-03-02T11:00:00.000Z' }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })
const failure = () =>
  json(
    {
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'INTERNAL_ERROR',
      detail: 'Something went wrong on our side.',
    },
    500
  )

/** What the server answers to each of the two reads of the home. */
let answers: Record<'money' | 'overview', () => Response | Promise<Response>>
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  answers = { money: () => json(money), overview: () => json(overview) }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) =>
    new URL((input as Request).url).pathname.endsWith('/money')
      ? answers.money()
      : answers.overview()
  )
})
afterEach(() => {
  vi.useRealTimers()
})

function renderHome() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <TodaySoFar />
      <OpsHome />
    </QueryClientProvider>
  )
  return client
}

const never = () => new Promise<Response>(() => {})
const attention = () => screen.findByRole('list')
const figure = () => screen.findByRole('link', { name: 'Money in today' })

describe('OpsHome', () => {
  it('has the figures of today, the last weeks as bars, and what needs attention', async () => {
    renderHome()

    expect((await figure()).closest('div')).toHaveTextContent(
      'Money in today$1,250.00+$250.00 vs yesterday'
    )
    expect(
      screen.getByText('Today until 12:00 UTC, next to the same time yesterday')
    ).not.toHaveClass('invisible')

    // The bars are for the eye. The table is what a screen reader has
    const chart = screen.getByRole('table', {
      name: 'Money in and out on each of the last 28 days, in UTC',
    })
    const rows = within(chart).getAllByRole('row')
    expect(rows).toHaveLength(29)
    expect(rows.at(-1)).toHaveTextContent('Today, Mon, Mar 2$1,250.00$300.50')
    // 27 days of $10.00 before it
    expect(screen.getByText('$1,520.00')).toBeInTheDocument()

    expect(
      within(await attention())
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'))
    ).toEqual(['/ops/holds', '/ops/approvals'])
  })

  it('has no place for money when the role reads none, and still says what waits', async () => {
    answers.money = () => json({})
    renderHome()
    await attention()
    expect(screen.queryByText(/Loading the figures/)).toBeNull()
    expect(screen.queryByText('Money in today')).toBeNull()
    expect(screen.queryByText(/Today until/)).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('has the held money and no chart for a role that reads only the holds', async () => {
    answers.money = () => json({ held: money.held })
    renderHome()
    expect(
      await screen.findByRole('link', { name: 'Held for a person' })
    ).toBeVisible()
    expect(screen.queryByText('Money in today')).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  })
})

describe('OpsHome: while it loads, and when it does not', () => {
  it('shows the list as soon as it is there, and does not wait for the sums', async () => {
    answers.money = never
    renderHome()
    expect(await attention()).toBeVisible()
    expect(screen.getByText('Loading the figures')).toBeInTheDocument()
    // No time of figures that are not there yet, only the room for it
    expect(screen.getByText(/^Today until/)).toHaveClass('invisible')
  })

  it('shows the figures as soon as they are there, and does not wait for the list', async () => {
    answers.overview = never
    renderHome()
    expect(await figure()).toBeVisible()
    expect(screen.getByText('Loading what needs attention')).toBeInTheDocument()
    // It never says that nothing waits before it knows
    expect(screen.queryByText('Nothing needs attention')).toBeNull()
  })

  it('says which part did not load, and loads that part again', async () => {
    answers.money = failure
    renderHome()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The figures did not load'
    )
    expect(await attention()).toBeVisible()

    answers.money = () => json(money)
    fetchMock.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await figure()).toBeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not say that nothing waits when the list did not load', async () => {
    answers.overview = failure
    renderHome()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The list did not load'
    )
    expect(screen.queryByText('Nothing needs attention')).toBeNull()
  })

  it('keeps both on screen when loading them again fails, and says so', async () => {
    const client = renderHome()
    await figure()
    await attention()
    answers.money = failure
    answers.overview = failure

    await act(() => client.refetchQueries())

    expect(
      await screen.findByText(/The figures could not be loaded again/)
    ).toBeVisible()
    expect(
      await screen.findByText(/The counts could not be loaded again/)
    ).toBeVisible()
    expect(await figure()).toBeVisible()
    expect(await attention()).toBeVisible()
  })
})

describe('OpsHome: the emergency stop', () => {
  it('leaves it to the banner of the layout for a role that reads the outbox', async () => {
    answers.overview = () => json({ ...overview, emergencyStop: STOP_IS_ON })
    renderHome()
    await attention()
    expect(screen.queryByText(/emergency stop/)).toBeNull()
  })

  it('says it is on to a role that has no banner', async () => {
    // JSON leaves out what is undefined, as the server leaves out the outbox
    answers.overview = () =>
      json({ ...overview, outbox: undefined, emergencyStop: STOP_IS_ON })
    renderHome()
    expect(
      await screen.findByText(
        /^The emergency stop is on since .+\. Background work waits until it is off, and nothing is lost\.$/
      )
    ).toBeVisible()
  })
})
