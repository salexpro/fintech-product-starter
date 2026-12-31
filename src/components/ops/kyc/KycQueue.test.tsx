import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { fakeBrowser } from '~test/support/fake-navigation'
import { rowsOf } from '~test/support/table-rows'

import type { KycApplication, KycApplicationState } from './kyc-query'
import { KycQueue } from './KycQueue'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const idOf = (n: number) =>
  `5e1c7a90-2b44-4c1d-8e6f-${String(n).padStart(12, '0')}`

const application = (
  n: number,
  state: KycApplicationState = 'in_review'
): KycApplication => ({
  id: idOf(n),
  customerId: `c0ffee00-0000-4000-8000-${String(n).padStart(12, '0')}`,
  userId: `user_${n}`,
  applicant: { name: `Applicant ${n}`, email: `applicant${n}@example.org` },
  state,
  version: 3,
  answers: {
    residenceCountry: 'PT',
    employmentStatus: 'employed',
    sourceOfFunds: 'salary',
    politicallyExposed: false,
    expectedActivity: null,
  },
  requestedInfo: null,
  outcomeReason: state === 'rejected' ? 'DOCUMENT_UNREADABLE' : null,
  retryAllowed: state === 'rejected',
  providerReference: `mock_kyc_${n}`,
  submissions: 1,
  submittedAt: '2026-03-02T09:00:00.000Z',
  decidedAt: state === 'in_review' ? null : '2026-03-02T10:00:00.000Z',
  createdAt: '2026-03-02T08:00:00.000Z',
  updatedAt: '2026-03-02T09:30:00.000Z',
})

/** Pages by state, id and cursor, as the server would answer. */
const PAGES: Record<
  string,
  { applications: KycApplication[]; nextCursor: string | null }
> = {
  'in_review::': {
    applications: [application(1), application(2)],
    nextCursor: 'page-2',
  },
  'in_review::page-2': { applications: [application(3)], nextCursor: null },
  'all::': {
    applications: [application(4, 'approved'), application(1)],
    nextCursor: null,
  },
  [`all:${idOf(4)}:`]: {
    applications: [application(4, 'approved')],
    nextCursor: null,
  },
  [`in_review:${idOf(4)}:`]: { applications: [], nextCursor: null },
  'expired::': { applications: [], nextCursor: null },
}

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const keyOf = (input: unknown) => {
  const url = new URL((input as Request).url)
  return ['state', 'id', 'cursor']
    .map((name) => url.searchParams.get(name) ?? '')
    .join(':')
}

/** What every request asked for, as `state:id:cursor`. */
const asked = () => fetchMock.mock.calls.map(([input]) => keyOf(input))

beforeEach(() => {
  fakeBrowser.reset('/ops/kyc')
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const page = PAGES[keyOf(input)]
    return page
      ? json(page)
      : json(
          {
            type: 'about:blank',
            title: 'Unprocessable Content',
            status: 422,
            code: 'VALIDATION_FAILED',
            detail: 'The request is not valid.',
          },
          422
        )
  })
})

afterEach(() => fakeBrowser.restore())

function renderQueue() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rendered = render(
    <QueryClientProvider client={client}>
      <KycQueue />
    </QueryClientProvider>
  )
  return { ...rendered, client }
}

describe('KycQueue: the filters in the URL', () => {
  it('shows the queue on the plain path, the longest waiting first, a page of 25', async () => {
    renderQueue()
    const link = await screen.findByRole('link', { name: 'Applicant 1' })
    expect(link).toHaveAttribute('href', `/ops/kyc/${idOf(1)}`)
    expect(screen.getByRole('table')).toHaveAccessibleName(
      'Applications waiting for a reviewer, the one that has waited longest first'
    )
    expect(rowsOf(screen.getByRole('table'))[0]).toEqual([
      'Applicant',
      'Lives in',
      'Waiting',
    ])
    expect(asked()).toEqual(['in_review::'])
    const url = new URL((fetchMock.mock.calls[0][0] as Request).url)
    expect(url.searchParams.get('limit')).toBe('25')
    expect(fakeBrowser.search).toBe('')
  })

  it('marks who says they are politically exposed, and nobody else', async () => {
    const { applications } = PAGES['in_review::']
    const exposed = structuredClone(applications)
    exposed[1].answers.politicallyExposed = true
    PAGES['in_review::'].applications = exposed
    try {
      renderQueue()
      const link = await screen.findByRole('link', {
        name: 'Applicant 2 Politically exposed',
      })
      expect(within(link).getByText('Politically exposed')).toHaveClass(
        'bg-warning-10'
      )
      expect(screen.getAllByText('Politically exposed')).toHaveLength(1)
    } finally {
      PAGES['in_review::'].applications = applications
    }
  })

  it('shows every state with All, keeps it in the URL, and goes back with Back', async () => {
    renderQueue()
    await screen.findByRole('link', { name: 'Applicant 1' })

    await userEvent.click(screen.getByRole('combobox', { name: 'State' }))
    await userEvent.click(await screen.findByRole('option', { name: 'All' }))

    expect(
      await screen.findByRole('link', { name: 'Applicant 4' })
    ).toBeVisible()
    expect(fakeBrowser.search).toBe('state=all')
    expect(screen.getByRole('table')).toHaveAccessibleName(
      'Applications, the newest first'
    )
    expect(screen.getByRole('table')).toHaveTextContent('Approved')

    act(() => fakeBrowser.back())
    expect(
      await screen.findByRole('link', { name: 'Applicant 2' })
    ).toBeVisible()
    expect(fakeBrowser.search).toBe('')
  })

  it('finds one application by its id, pasted in capitals with spaces', async () => {
    fakeBrowser.reset('/ops/kyc', 'state=all')
    renderQueue()
    await screen.findByRole('link', { name: 'Applicant 4' })

    await userEvent.type(
      screen.getByRole('textbox', { name: 'Application id' }),
      `  ${idOf(4).toUpperCase()} {Enter}`
    )

    expect(fakeBrowser.search).toBe(`state=all&id=${idOf(4)}`)
    const table = await screen.findByRole('table')
    expect(within(table).getAllByRole('link')).toHaveLength(1)
  })

  it('says so when what was typed is not an id, and asks for nothing', async () => {
    renderQueue()
    await screen.findByRole('link', { name: 'Applicant 1' })
    const before = asked().length

    await userEvent.type(
      screen.getByRole('textbox', { name: 'Application id' }),
      'Applicant 4{Enter}'
    )

    expect(
      await screen.findByText('That is not an application id. Paste all of it.')
    ).toBeVisible()
    expect(fakeBrowser.search).toBe('')
    expect(asked()).toHaveLength(before)
  })
})

describe('KycQueue: an id the API would refuse', () => {
  // The shape of a UUID, with a version and a variant no UUID has
  const NOT_A_UUID = '5e1c7a90-2b44-0c1d-0e6f-000000000004'

  it('says so when it is typed, and asks for nothing', async () => {
    renderQueue()
    await screen.findByRole('link', { name: 'Applicant 1' })
    const before = asked().length

    await userEvent.type(
      screen.getByRole('textbox', { name: 'Application id' }),
      `${NOT_A_UUID}{Enter}`
    )

    expect(
      await screen.findByText('That is not an application id. Paste all of it.')
    ).toBeVisible()
    expect(fakeBrowser.search).toBe('')
    expect(asked()).toHaveLength(before)
  })

  it('reads it from a link as no id, rather than ask and show an error', async () => {
    fakeBrowser.reset('/ops/kyc', `id=${NOT_A_UUID}`)
    renderQueue()
    expect(
      await screen.findByRole('link', { name: 'Applicant 1' })
    ).toBeVisible()
    expect(asked()).toEqual(['in_review::'])
    expect(screen.queryByText('The applications did not load')).toBeNull()
  })
})

describe('KycQueue: the pager', () => {
  it('moves to the next page with its cursor in the URL', async () => {
    renderQueue()
    await screen.findByRole('link', { name: 'Applicant 1' })

    await userEvent.click(screen.getByRole('button', { name: /Next/ }))

    expect(
      await screen.findByRole('link', { name: 'Applicant 3' })
    ).toBeVisible()
    expect(fakeBrowser.search).toBe('cursor=page-2')
    expect(screen.getByRole('button', { name: /First page/ })).toBeVisible()
  })
})

describe('KycQueue: nothing to show', () => {
  it('says the queue is empty in plain words', async () => {
    PAGES['in_review::'] = { applications: [], nextCursor: null }
    try {
      renderQueue()
      expect(
        await screen.findByText('Nothing waits for a reviewer')
      ).toBeVisible()
    } finally {
      PAGES['in_review::'] = {
        applications: [application(1), application(2)],
        nextCursor: 'page-2',
      }
    }
  })

  it('offers to look in every state when an id is not in the queue', async () => {
    fakeBrowser.reset('/ops/kyc', `id=${idOf(4)}`)
    renderQueue()

    expect(
      await screen.findByText('No application has this id here')
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Look in all' }))

    expect(
      await screen.findByRole('link', { name: 'Applicant 4' })
    ).toBeVisible()
    expect(fakeBrowser.search).toBe(`id=${idOf(4)}&state=all`)
  })

  it('offers the way back to the queue from a state with none', async () => {
    fakeBrowser.reset('/ops/kyc', 'state=expired')
    renderQueue()

    expect(
      await screen.findByText('No application is in this state')
    ).toBeVisible()
    await userEvent.click(
      screen.getByRole('button', { name: 'Back to the queue' })
    )
    expect(
      await screen.findByRole('link', { name: 'Applicant 1' })
    ).toBeVisible()
  })

  it('says the list did not load, with the reason, and keeps First page', async () => {
    fakeBrowser.reset('/ops/kyc', 'cursor=old-cursor')
    renderQueue()

    expect(
      await screen.findByText('The applications did not load')
    ).toBeVisible()
    expect(screen.getByText('The request is not valid.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /First page/ }))
    expect(
      await screen.findByRole('link', { name: 'Applicant 1' })
    ).toBeVisible()
  })

  it('keeps the loaded applications on screen when loading them again fails', async () => {
    const { client } = renderQueue()
    await screen.findByRole('link', { name: 'Applicant 1' })
    fetchMock.mockImplementation(async () =>
      json(
        {
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'INTERNAL_ERROR',
        },
        500
      )
    )

    await act(() => client.refetchQueries())

    expect(
      await screen.findByText(
        'The applications could not be loaded again. These are the ones loaded before.'
      )
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'Applicant 1' })).toBeVisible()
  })
})
