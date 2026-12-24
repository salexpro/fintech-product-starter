import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ageOf, OpsHome } from './OpsHome'
import { opsOverviewQueryOptions, type OpsOverview } from './overview-query'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const NOW = new Date('2026-03-02T12:00:00.000Z')

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const everything: OpsOverview = {
  alerts: { open: 2, oldestAt: '2026-03-02T11:40:00.000Z' },
  identityReviews: { waiting: 3, oldestAt: '2026-03-02T09:00:00.000Z' },
  businessReviews: { waiting: 1, oldestAt: '2026-03-02T11:00:00.000Z' },
  holds: { open: 1, oldestAt: '2026-02-28T12:00:00.000Z' },
  travelRuleReviews: { waiting: 1, oldestAt: '2026-03-02T10:00:00.000Z' },
  transfers: {
    parked: 2,
    oldestParkedAt: '2026-03-02T11:15:00.000Z',
    otherStuck: 3,
  },
  outbox: { dead: 0 },
  orders: { stuck: 1 },
  conversions: { stuck: 0 },
  reconciliation: {
    openBreaks: 2,
    oldestAt: '2026-03-02T10:00:00.000Z',
    importProblem: null,
  },
  emergencyStop: { on: false, changedAt: null },
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => json(everything))
})

function renderHome(overview?: OpsOverview) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  if (overview)
    client.setQueryData(opsOverviewQueryOptions().queryKey, overview)
  const rendered = render(
    <QueryClientProvider client={client}>
      <OpsHome now={() => NOW} />
    </QueryClientProvider>
  )
  return { ...rendered, client }
}

const card = (name: string) => screen.getByRole('region', { name })

describe('OpsHome: one card per count', () => {
  it('shows each count with what it is, the oldest age, and a link to its queue', async () => {
    renderHome()

    const reviews = await screen.findByRole('region', {
      name: 'Identity reviews',
    })
    expect(reviews).toHaveTextContent('3applications wait for a reviewer')
    expect(reviews).toHaveTextContent('The oldest has waited 3 hours.')
    expect(
      within(reviews).getByRole('link', { name: 'Open identity reviews' })
    ).toHaveAttribute('href', '/ops/kyc')

    // First, whatever else waits
    const [first] = screen.getAllByRole('region')
    expect(first).toBe(card('Alerts'))
    expect(first).toHaveTextContent('2problems of the platform are open')
    expect(first).toHaveTextContent('The oldest has been open for 20 minutes.')
    expect(within(first).getByRole('link')).toHaveAttribute(
      'href',
      '/ops/alerts'
    )

    expect(card('Business reviews')).toHaveTextContent(
      '1business waits for a reviewer'
    )
    expect(within(card('Business reviews')).getByRole('link')).toHaveAttribute(
      'href',
      '/ops/kyb'
    )
    expect(card('Holds')).toHaveTextContent('1hold waits for a decision')
    expect(card('Holds')).toHaveTextContent('The oldest has waited 2 days.')
    expect(card('Travel Rule reviews')).toHaveTextContent(
      '1send waits for a reviewer'
    )
    expect(
      within(card('Travel Rule reviews')).getByRole('link')
    ).toHaveAttribute('href', '/ops/travel-rule')
    expect(card('Parked transfers')).toHaveTextContent(
      'The oldest has been parked for 45 minutes.'
    )
    expect(card('Parked transfers')).toHaveTextContent(
      '3 more need a person, behind a dead event or an answer that cannot be read.'
    )
    // Where those are listed too
    expect(within(card('Parked transfers')).getByRole('link')).toHaveAttribute(
      'href',
      '/ops/transfers?view=stuck'
    )
    expect(card('Dead events')).toHaveTextContent(
      '0events used their last attempt'
    )
    expect(card('Stuck orders')).toHaveTextContent('1order needs a person')
    expect(within(card('Stuck conversions')).getByRole('link')).toHaveAttribute(
      'href',
      '/ops/conversions'
    )
  })

  it('counts the differences in the ledger only where it is in TigerBeetle', () => {
    const { unmount } = renderHome(everything)
    expect(screen.queryByText('Differences in the ledger')).toBeNull()
    unmount()

    renderHome({ ...everything, ledger: { stuck: 2 } })
    const differences = card('Differences in the ledger')
    expect(differences).toHaveTextContent(
      '2journals have not been the same in TigerBeetle and Postgres for ten minutes or more'
    )
    expect(within(differences).getByRole('link')).toHaveAttribute(
      'href',
      '/ops/ledger'
    )
  })

  it('leads to the open breaks, and to the days when the import has stopped', () => {
    const { unmount } = renderHome(everything)
    const breaks = card('Differences with the bank')
    expect(breaks).toHaveTextContent('2reconciliation breaks are open')
    expect(breaks).toHaveTextContent('The oldest has been open for 2 hours.')
    expect(within(breaks).getByRole('link')).toHaveAttribute(
      'href',
      '/ops/reconciliation?view=breaks'
    )
    unmount()

    renderHome({
      ...everything,
      reconciliation: {
        openBreaks: 0,
        oldestAt: null,
        importProblem: 'refused',
      },
    })
    const stopped = card('Differences with the bank')
    expect(stopped).toHaveTextContent(
      'The import of bank statements has stopped.'
    )
    expect(within(stopped).getByRole('link')).toHaveAttribute(
      'href',
      '/ops/reconciliation'
    )
  })

  it('shows only the cards the API sent, and says so when there are none', () => {
    const { unmount } = renderHome({
      holds: { open: 0, oldestAt: null },
      emergencyStop: { on: false, changedAt: null },
    })
    expect(screen.getAllByRole('region')).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'Holds' })).toBeVisible()
    expect(
      screen.queryByRole('region', { name: 'Identity reviews' })
    ).toBeNull()
    expect(screen.queryByText(/The oldest/)).toBeNull()
    unmount()

    renderHome({ emergencyStop: { on: false, changedAt: null } })
    expect(screen.getByText(/Your role reads none of the queues/)).toBeVisible()
  })
})

describe('OpsHome: the emergency stop', () => {
  it('says plainly that it is off', () => {
    renderHome(everything)
    expect(
      screen.getByText(
        'The emergency stop is off. Background work runs as usual.'
      )
    ).toBeVisible()
  })

  it('says it is on as a status, with a link to the outbox for those who read it', () => {
    renderHome({
      ...everything,
      emergencyStop: { on: true, changedAt: '2026-03-02T11:00:00.000Z' },
    })
    expect(
      screen.getByText(
        /^The emergency stop is on since .+\. Background work waits/
      )
    ).toBeVisible()
    // The layout's banner is the warning: the home does not say it twice
    expect(screen.queryByRole('alert')).toBeNull()
    expect(
      screen.getAllByRole('link', { name: 'Open the outbox' })
    ).toHaveLength(2)
  })

  it('leaves the outbox link out for a role that does not read it', () => {
    const withoutOutbox: OpsOverview = {
      ...everything,
      emergencyStop: { on: true, changedAt: null },
    }
    delete withoutOutbox.outbox
    renderHome(withoutOutbox)
    expect(screen.getByText(/^The emergency stop is on\./)).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Open the outbox' })).toBeNull()
  })
})

describe('OpsHome: a load that fails', () => {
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

  it('says the counts did not load, and tries again', async () => {
    fetchMock.mockImplementationOnce(async () => failure())
    renderHome()

    expect(await screen.findByText('The counts did not load')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Try again/ }))
    expect(
      await screen.findByRole('region', { name: 'Identity reviews' })
    ).toBeVisible()
  })

  it('keeps the counts on screen when loading them again fails', async () => {
    const { client } = renderHome()
    await screen.findByRole('region', { name: 'Identity reviews' })
    fetchMock.mockImplementation(async () => failure())

    await act(() => client.refetchQueries())

    expect(
      await screen.findByText(/The counts could not be loaded again/)
    ).toBeVisible()
    expect(card('Identity reviews')).toBeVisible()
  })
})

describe('ageOf', () => {
  it.each([
    ['2026-03-02T11:59:30.000Z', 'less than a minute'],
    ['2026-03-02T11:59:00.000Z', '1 minute'],
    ['2026-03-02T10:00:00.000Z', '2 hours'],
    ['2026-03-01T11:00:00.000Z', '25 hours'],
    ['not a time', 'less than a minute'],
  ])('writes %s as %s', (iso, words) => {
    expect(ageOf(iso, NOW)).toBe(words)
  })
})
