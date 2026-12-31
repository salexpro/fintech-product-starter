import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { OnboardingAnswersData, OnboardingData } from './onboarding-query'
import { OnboardingForm, type OnboardingFormProps } from './OnboardingForm'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => fetchMock.mockReset())

const saved: OnboardingAnswersData = {
  residenceCountry: 'PT',
  employmentStatus: 'employed',
  sourceOfFunds: 'salary',
  politicallyExposed: false,
  expectedActivity: null,
}

const answer: OnboardingData = {
  status: 'being_checked',
  application: {
    id: '0193a1f2-5b7c-7d3e-9f10-2a3b4c5d6e7f',
    state: 'submitted',
    answers: saved,
    requestedInfo: null,
    checkUrl: null,
    declineReason: null,
    submittedAt: '2026-03-02T09:00:00.000Z',
    decidedAt: null,
    createdAt: '2026-03-02T09:00:00.000Z',
    updatedAt: '2026-03-02T09:00:00.000Z',
  },
  timeline: [],
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

function renderForm(props: Partial<OnboardingFormProps> = {}) {
  const onDone = vi.fn()
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <OnboardingForm
        name="Sam Patel"
        answers={null}
        requestedInfo={null}
        onDone={onDone}
        {...props}
      />
    </QueryClientProvider>
  )
  return { onDone }
}

/** The one request the form sent. */
async function sent() {
  expect(fetchMock).toHaveBeenCalledOnce()
  const request = fetchMock.mock.calls[0][0] as Request
  return {
    method: request.method,
    path: new URL(request.url).pathname,
    key: request.headers.get('Idempotency-Key'),
    body: await request.clone().json(),
  }
}

describe('OnboardingForm', () => {
  it('shows the name of the sign-in, read only, and asks nothing to type', () => {
    renderForm()
    const name = screen.getByRole('textbox', { name: 'Name' })
    expect(name).toHaveValue('Sam Patel')
    expect(name).toHaveAttribute('readonly')
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(
      screen.getByRole('combobox', { name: /Country you live in/ })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('combobox', { name: /Employment status/ })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('combobox', { name: /Where your money comes from/ })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('radiogroup', { name: /senior public office/ })
    ).toBeInTheDocument()
    // Not asked unless a check wants it
    expect(screen.queryByText(/expect to move each month/)).toBeNull()
  })

  it('names every question left open, and sends nothing', async () => {
    const { onDone } = renderForm()
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    expect(
      await screen.findByText('Choose the country you live in')
    ).toBeInTheDocument()
    expect(
      screen.getByText('Choose your employment status')
    ).toBeInTheDocument()
    expect(
      screen.getByText('Choose the main source of your money')
    ).toBeInTheDocument()
    expect(screen.getByText('Choose yes or no')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('leads to the sign-in when the session has ended meanwhile', async () => {
    // The client looks once more whether the session is there: a new answer each time
    fetchMock.mockImplementation(async () =>
      json(
        {
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          code: 'UNAUTHENTICATED',
          detail: 'Sign in to continue.',
        },
        401
      )
    )
    renderForm()
    await userEvent.click(
      screen.getByRole('button', { name: 'Save for later' })
    )
    expect(
      await screen.findByRole('link', { name: 'Sign in to continue.' })
    ).toHaveAttribute('href', expect.stringContaining('/sign-in?next='))
  })

  it('moves to the first question left open, and ties each message to its question', async () => {
    renderForm()
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    expect(
      screen.getByRole('combobox', { name: /Country you live in/ })
    ).toHaveFocus()

    const group = screen.getByRole('radiogroup', {
      name: /senior public office/,
    })
    expect(group).toHaveAttribute('aria-required', 'true')
    expect(group).toHaveAttribute('aria-invalid', 'true')
    const described = (group.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
    expect(described).toEqual([
      expect.stringMatching(/politically exposed person/),
      expect.stringMatching(/Choose yes or no/),
    ])
  })

  it('moves to the yes or no question when it is the one left open', async () => {
    renderForm({ answers: { ...saved, politicallyExposed: null } })
    const group = screen.getByRole('radiogroup', {
      name: /senior public office/,
    })
    expect(group).not.toHaveAttribute('aria-invalid')
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    expect(group.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toHaveAttribute('role', 'radio')
  })

  it('moves to the question the server refused', async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        {
          type: 'about:blank',
          title: 'Unprocessable Content',
          status: 422,
          code: 'VALIDATION_FAILED',
          detail: 'A field is missing or wrong.',
          errors: [{ path: 'sourceOfFunds', message: 'Not on the list' }],
        },
        422
      )
    )
    renderForm({ answers: saved })
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    await vi.waitFor(() =>
      expect(
        screen.getByRole('combobox', { name: /Where your money comes from/ })
      ).toHaveFocus()
    )
  })

  it('sends the answers with a key, and hands on what the server answered', async () => {
    fetchMock.mockResolvedValueOnce(json(answer))
    const { onDone } = renderForm({ answers: saved })
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )

    expect(await sent()).toEqual({
      method: 'POST',
      path: '/api/v1/onboarding/submit',
      key: expect.stringMatching(/^[0-9a-f-]{36}$/),
      body: {
        residenceCountry: 'PT',
        employmentStatus: 'employed',
        sourceOfFunds: 'salary',
        politicallyExposed: false,
        expectedActivity: null,
      },
    })
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith(answer, 'sent'))
  })

  it('sends once for two presses in one frame', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json(answer)))
    const { onDone } = renderForm({ answers: saved })
    const button = screen.getByRole('button', { name: 'Send for checking' })
    act(() => {
      button.click()
      button.click()
    })
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    // Let a second send, had one been queued, go out
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('saves for later without sending', async () => {
    fetchMock.mockResolvedValueOnce(json({ ...answer, status: 'in_progress' }))
    const { onDone } = renderForm({ answers: saved })
    await userEvent.click(
      screen.getByRole('button', { name: 'Save for later' })
    )
    expect(await sent()).toMatchObject({
      method: 'PUT',
      path: '/api/v1/onboarding/draft',
    })
    await vi.waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'in_progress' }),
        'saved'
      )
    )
  })

  it('saves a form answered in part, and sends only a complete one', async () => {
    fetchMock.mockResolvedValueOnce(json({ ...answer, status: 'in_progress' }))
    const partly: OnboardingAnswersData = {
      residenceCountry: 'PT',
      employmentStatus: null,
      sourceOfFunds: null,
      politicallyExposed: null,
      expectedActivity: null,
    }
    const { onDone } = renderForm({ answers: partly })
    await userEvent.click(
      screen.getByRole('button', { name: 'Save for later' })
    )
    expect(await sent()).toMatchObject({
      method: 'PUT',
      path: '/api/v1/onboarding/draft',
      body: partly,
    })
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alert')).toBeNull()

    // The same answers, sent: refused here, with what is missing named
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    expect(
      await screen.findByText('Choose your employment status')
    ).toBeInTheDocument()
    expect(screen.queryByText('Choose the country you live in')).toBeNull()
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('asks the question a check asked, and wants an answer to it', async () => {
    const { onDone } = renderForm({
      answers: saved,
      requestedInfo: 'expected_activity',
    })
    expect(
      screen.getByRole('combobox', {
        name: /How much do you expect to move each month\?/,
      })
    ).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    expect(
      await screen.findByText('Choose an amount', { selector: '[role=alert]' })
    ).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('shows a field error from the server under its field', async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        {
          type: 'about:blank',
          title: 'Unprocessable Content',
          status: 422,
          code: 'ONBOARDING_INFO_MISSING',
          detail: 'Answer the question the check asked, then send again.',
          errors: [{ path: 'sourceOfFunds', message: 'Not on the list' }],
        },
        422
      )
    )
    const { onDone } = renderForm({ answers: saved })
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    expect(await screen.findByText('Not on the list')).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('says what went wrong, and sends the same request again under the same key', async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        {
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          code: 'ONBOARDING_LOCKED',
          detail:
            'Your application is being checked. You cannot change it until it comes back.',
        },
        409
      )
    )
    renderForm({ answers: saved })
    const send = screen.getByRole('button', { name: 'Send for checking' })
    await userEvent.click(send)
    expect(
      await screen.findByText(/Your application is being checked/)
    ).toBeInTheDocument()
    const first = (fetchMock.mock.calls[0][0] as Request).headers.get(
      'Idempotency-Key'
    )

    fetchMock.mockResolvedValueOnce(json(answer))
    await userEvent.click(send)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(
      (fetchMock.mock.calls[1][0] as Request).headers.get('Idempotency-Key')
    ).toBe(first)
  })
})
