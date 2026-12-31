import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'

import type { BusinessApplicationData, BusinessData } from './business-query'
import { BusinessFlow } from './BusinessFlow'

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)
beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const ID = '5e1c7a90-2b44-4c1d-8e6f-000000000001'
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const person = {
  country: 'PT',
  control: null,
  isDirector: false,
  isSeniorManager: false,
  isApplicant: false,
  authority: null,
  politicallyExposed: false,
  throughCompany: false,
} as const

const application: BusinessApplicationData = {
  id: ID,
  state: 'draft',
  company: {
    legalName: 'Example Bakery Lda',
    legalForm: 'private_limited',
    registrationNumber: 'DEMO-PT-1001',
    country: 'PT',
    registeredAddress: '1 Example Street, Lisbon',
    activity: 'food_and_drink',
    pick: 'example_bakery',
  },
  people: [
    {
      ...person,
      name: 'Visitor 4821',
      shareBps: 6_000,
      isDirector: true,
      isApplicant: true,
      authority: 'director',
      pick: null,
    },
    { ...person, name: 'Marta Sol', shareBps: 4_000, pick: 'marta_sol' },
  ],
  noOwnerReason: null,
  requestedChange: null,
  declineReason: null,
  expiryReason: null,
  submittedAt: null,
  decidedAt: null,
}

const viewOf = (patch: Partial<BusinessData> = {}): BusinessData => ({
  open: true,
  status: 'in_progress',
  ownerThresholdBps: 2_500,
  application,
  timeline: [],
  ...patch,
})
const empty = viewOf({ status: 'not_started', application: null })

function renderFlow(initial: BusinessData) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false, staleTime: Infinity } },
        })
      }
    >
      <LiveRegion>
        <BusinessFlow name="Visitor 4821" initial={initial} />
      </LiveRegion>
    </QueryClientProvider>
  )
}

const press = (name: string | RegExp) =>
  userEvent.click(screen.getByRole('button', { name }))
async function choose(question: string | RegExp, answer: string) {
  await userEvent.click(screen.getByRole('combobox', { name: question }))
  await userEvent.click(await screen.findByRole('option', { name: answer }))
}
/** The writes sent, as method, path and body. */
const writes = () =>
  Promise.all(
    fetchMock.mock.calls
      .map(([input]) => input as Request)
      .filter(({ method }) => method !== 'GET')
      .map(async (request) => ({
        call: `${request.method} ${new URL(request.url).pathname}`,
        body: await request.clone().json(),
      }))
  )

describe('the business form', () => {
  it('goes step by step, and stays on one that is not answered', async () => {
    renderFlow(empty)
    await press('Next')
    expect(await screen.findByText('Choose which company it is')).toBeVisible()
    await choose(/^Company/, 'Example Studio Ltd')
    // The sandbox says what the check will find
    expect(screen.getByText(/it was dissolved/)).toBeVisible()
    await press('Next')
    expect(await screen.findByRole('heading', { name: 'You' })).toBeVisible()
    const before = await writes()

    await press('Next')
    expect(
      await screen.findByText('Choose how you may act for the business')
    ).toBeVisible()
    expect(screen.getByText('Choose how large the share is')).toBeVisible()
    expect(
      screen.getByRole('combobox', { name: /Country you live in/ })
    ).toHaveFocus()
    expect(await writes()).toEqual(before)
  })

  it('says before the first Next that it makes this a business account, and not after', () => {
    const words = /^Next saves this as a business account\./
    const { unmount } = renderFlow(empty)
    expect(screen.getByText(words)).toBeVisible()
    unmount()
    renderFlow(viewOf({ status: 'in_progress' }))
    expect(screen.queryByText(words)).toBeNull()
  })

  describe('saves a finished step on Next, without a word', () => {
    const draft = (company: string, patch = {}) => ({
      call: 'PUT /api/v1/business/draft',
      body: {
        company,
        applicant: null,
        people: [],
        noOwnerReason: null,
        ...patch,
      },
    })
    const saved = () => json({ applicationId: ID, status: 'in_progress' })

    it('goes on without waiting for the server', async () => {
      renderFlow(empty)
      await choose(/^Company/, 'Example Bakery Lda')
      // The server never answers here
      await press('Next')
      expect(screen.getByRole('heading', { name: 'You' })).toBeVisible()
      expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled()
      expect(await writes()).toEqual([draft('example_bakery')])
    })

    it('says nothing of it, and stays on the step', async () => {
      renderFlow(empty)
      fetchMock.mockImplementation(async (input) =>
        (input as Request).method === 'PUT'
          ? saved()
          : json(viewOf({ application: { ...application, people: [] } }))
      )
      await choose(/^Company/, 'Example Bakery Lda')
      await press('Next')
      await screen.findByRole('heading', {
        name: 'Finish your business application',
      })
      // Long enough for an announcement to be there, if there were one
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
      expect(screen.getByRole('heading', { name: 'You' })).toBeVisible()
    })

    it('leaves out a later step that is half answered, and shows no error for it', async () => {
      renderFlow(empty)
      fetchMock.mockImplementation(async (input) =>
        (input as Request).method === 'PUT' ? saved() : never()
      )
      await choose(/^Company/, 'Example Bakery Lda')
      await press('Next')
      await choose(/Country you live in/, 'Portugal')
      await press('Back')
      await choose(/^Company/, 'Example Studio Ltd')
      await press('Next')
      await waitFor(async () =>
        expect(await writes()).toEqual([
          draft('example_bakery'),
          draft('example_studio'),
        ])
      )
      expect(screen.queryByRole('alert')).toBeNull()
      // It is still in the form
      expect(
        screen.getByRole('combobox', { name: /Country you live in/ })
      ).toHaveTextContent('Portugal')
    })

    it('saves nothing again that has not changed', async () => {
      renderFlow(viewOf())
      await press('Next')
      await press('Next')
      expect(await writes()).toEqual([])
    })

    it('sends one after the other, so an early save never lands on a later one', async () => {
      renderFlow(viewOf())
      let answer: (response: Response) => void = () => {}
      fetchMock.mockImplementation((input) =>
        (input as Request).method === 'PUT'
          ? new Promise((resolve) => (answer = resolve))
          : never()
      )
      await choose(/^Company/, 'Example Studio Ltd')
      await press('Next')
      await choose(/^Your share/, '50%')
      await press('Next')
      await press('Send for checking')
      expect((await writes()).map(({ call }) => call)).toEqual([
        'PUT /api/v1/business/draft',
      ])
      answer(saved())
      await waitFor(async () => expect(await writes()).toHaveLength(2))
      answer(saved())
      await waitFor(async () =>
        expect((await writes()).map(({ call }) => call)).toEqual([
          'PUT /api/v1/business/draft',
          'PUT /api/v1/business/draft',
          'POST /api/v1/business/submit',
        ])
      )
    })

    it('says nothing when it fails either, and saves again on the next one', async () => {
      renderFlow(empty)
      fetchMock.mockImplementation(async () => json({ status: 503 }, 503))
      await choose(/^Company/, 'Example Bakery Lda')
      await press('Next')
      await waitFor(async () => expect(await writes()).toHaveLength(1))
      await press('Back')
      await press('Next')
      await waitFor(async () => expect(await writes()).toHaveLength(2))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByRole('heading', { name: 'You' })).toBeVisible()
    })
  })

  it('sends the whole application, and shows what the server says after', async () => {
    renderFlow(viewOf())
    await press('Next')
    await press('Next')
    expect(
      await screen.findByText('Shares listed, with yours: 100%.')
    ).toBeVisible()
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'POST'
        ? json({ applicationId: ID, status: 'being_checked' })
        : json(
            viewOf({
              status: 'being_checked',
              application: { ...application, state: 'submitted' },
            })
          )
    )
    await press('Send for checking')
    const heading = await screen.findByRole('heading', {
      name: 'We are checking the business',
    })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(await writes()).toEqual([
      {
        call: 'POST /api/v1/business/submit',
        body: {
          company: 'example_bakery',
          applicant: {
            country: 'PT',
            authority: 'director',
            shareBps: 6_000,
            control: null,
            isSeniorManager: false,
            politicallyExposed: false,
            throughCompany: false,
          },
          people: [
            {
              person: 'marta_sol',
              isDirector: false,
              shareBps: 4_000,
              control: null,
              isSeniorManager: false,
              politicallyExposed: false,
              throughCompany: false,
            },
          ],
          noOwnerReason: null,
        },
      },
    ])
    // What was sent stays to read, and the form is gone
    expect(screen.getByText('Example Bakery Lda')).toBeVisible()
    expect(screen.queryByRole('form')).toBeNull()
  })

  it('asks why no owner is named only while nobody is one', async () => {
    renderFlow(viewOf())
    await press('Next')
    await choose(/^Your share/, '10%')
    await press('Next')
    expect(screen.queryByRole('combobox', { name: /Why no owner/ })).toBeNull()
    await press(/Take off the list/)
    expect(
      await screen.findByRole('combobox', { name: /Why no owner is named/ })
    ).toBeVisible()
    await press('Send for checking')
    expect(await screen.findByText(/Nobody holds 25% or more/)).toBeVisible()
    await choose(/Why no owner/, 'Ownership is spread over many people')
    await press('Send for checking')
    expect(
      await screen.findByText(/list at least one senior manager/)
    ).toBeVisible()
    expect((await writes()).map(({ call }) => call)).not.toContain(
      'POST /api/v1/business/submit'
    )
  })

  it('refuses more than the whole of a business', async () => {
    renderFlow(viewOf())
    await press('Next')
    await choose(/^Your share/, '75%')
    await press('Next')
    await press('Send for checking')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The shares add up to 115%. They cannot pass 100%.'
    )
  })

  it('saves what is there, without the parts not begun, and stays open', async () => {
    renderFlow(empty)
    await choose(/^Company/, 'Example Bakery Lda')
    fetchMock.mockImplementation(async (input) =>
      (input as Request).method === 'PUT'
        ? json({ applicationId: ID, status: 'in_progress' })
        : json(viewOf({ application: { ...application, people: [] } }))
    )
    await press('Save for later')
    await screen.findByRole('heading', {
      name: 'Finish your business application',
    })
    expect(await writes()).toEqual([
      {
        call: 'PUT /api/v1/business/draft',
        body: {
          company: 'example_bakery',
          applicant: null,
          people: [],
          noOwnerReason: null,
        },
      },
    ])
    expect(screen.getByRole('form')).toBeVisible()
  })

  it('shows a refusal of the server that names no field', async () => {
    renderFlow(empty)
    fetchMock.mockImplementation(async () =>
      json(
        {
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          code: 'CUSTOMER_IS_PERSON',
          detail: 'This account is for you as a person.',
        },
        409
      )
    )
    await press('Save for later')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This account is for you as a person.'
    )
  })

  it('opens on the part a reviewer asks to change, and says which', () => {
    renderFlow(
      viewOf({
        status: 'more_needed',
        application: {
          ...application,
          state: 'needs_info',
          requestedChange: 'CHECK_PEOPLE',
        },
      })
    )
    expect(
      screen.getByText(/Look again at the people you listed/)
    ).toBeVisible()
    expect(
      screen.getByRole('heading', { name: 'The other people' })
    ).toBeVisible()
    expect(screen.getByRole('combobox', { name: /^Name/ })).toHaveTextContent(
      'Marta Sol'
    )
  })
})

describe('the page once the form is gone', () => {
  it('shows the record of an approved business, and the way to a deposit', () => {
    renderFlow(
      viewOf({
        status: 'approved',
        application: { ...application, state: 'approved' },
      })
    )
    expect(
      screen.getByRole('link', { name: /Make a deposit/ })
    ).toHaveAttribute('href', '/app/deposit')
    const people = screen.getByRole('heading', { name: 'The people behind it' })
    const card = people.closest('div')!.parentElement!
    expect(within(card).getByText('Marta Sol')).toBeVisible()
    expect(within(card).getByText('You')).toBeVisible()
    expect(screen.queryByRole('form')).toBeNull()
  })

  it('starts again after a decline that allows it, from the last answers', async () => {
    renderFlow(
      viewOf({
        status: 'declined_can_retry',
        application: {
          ...application,
          state: 'rejected',
          declineReason: 'OWNERSHIP_UNCLEAR',
        },
      })
    )
    expect(
      screen.getByText('It was not clear who owns or controls the business.')
    ).toBeVisible()
    await press('Start again')
    expect(screen.getByRole('form')).toBeVisible()
    expect(
      screen.getByRole('combobox', { name: /^Company/ })
    ).toHaveTextContent('Example Bakery Lda')
  })

  it('offers no way on after a final decline', () => {
    renderFlow(viewOf({ status: 'declined_final' }))
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('link', { name: 'Contact support' })).toBeVisible()
  })

  it('says why it was closed, for each case', () => {
    for (const [expiryReason, words] of [
      ['left_unfinished', 'Nobody changed it for 30 days.'],
      ['checks_not_finished', 'We could not finish the checks.'],
    ] as const) {
      const { unmount } = renderFlow(
        viewOf({
          status: 'expired',
          application: { ...application, state: 'expired', expiryReason },
        })
      )
      expect(screen.getByText(words)).toBeVisible()
      unmount()
    }
  })

  it('names the steps ahead for what they are before anything happened', () => {
    const { unmount } = renderFlow(empty)
    expect(
      screen.getByRole('heading', { name: 'What happens next' })
    ).toBeVisible()
    expect(screen.queryByText('What happened so far')).toBeNull()
    unmount()
    renderFlow(
      viewOf({
        timeline: [
          {
            id: '1',
            state: 'in_progress',
            at: '2026-03-02T09:00:00.000Z',
            title: 'Application started',
            tone: 'current',
          },
        ],
      })
    )
    expect(
      screen.getByRole('heading', { name: 'What happened so far' })
    ).toBeVisible()
  })
})
