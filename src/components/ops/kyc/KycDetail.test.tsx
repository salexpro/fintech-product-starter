import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  configure,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { kycGateMessage, type KycGateReason } from '~domain/onboarding/ops-gate'
import { meQueryKey } from '~components/auth/use-me'
import { opsOverviewQueryOptions } from '~components/ops/home/overview-query'
import type { Me } from '~lib/api/types'

import { KycDetail } from './KycDetail'
import {
  kycApplicationQueryOptions,
  type KycActionAnswer,
  type KycApplicationDetail,
  type KycApplicationState,
} from './kyc-query'

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

// Queries find what is on the page. What the live region says, out of
// sight, is read from the region itself.
configure({ defaultIgnore: 'script, style, [data-slot="live-region"] *' })

// The screen reads the cache unless a test lets a request through
const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const APPLICATION_ID = '5e1c7a90-2b44-4c1d-8e6f-000000000001'
const allowed: KycActionAnswer = { allowed: true }
const refused = (
  reason: KycGateReason,
  state: KycApplicationState = 'in_review'
): KycActionAnswer => ({
  allowed: false,
  reason,
  message: kycGateMessage(reason, state),
})

const waiting: KycApplicationDetail = {
  application: {
    id: APPLICATION_ID,
    customerId: 'c0ffee00-0000-4000-8000-000000000001',
    userId: 'user_sam',
    applicant: { name: 'Sam Patel', email: 'sam.patel@example.org' },
    state: 'in_review',
    version: 5,
    answers: {
      residenceCountry: 'PT',
      employmentStatus: 'self_employed',
      sourceOfFunds: 'business_income',
      politicallyExposed: true,
      expectedActivity: null,
    },
    requestedInfo: null,
    outcomeReason: null,
    retryAllowed: false,
    providerReference: 'mock_kyc_1',
    submissions: 1,
    submittedAt: '2026-03-02T09:00:00.000Z',
    decidedAt: null,
    createdAt: '2026-03-02T08:55:00.000Z',
    updatedAt: '2026-03-02T09:05:00.000Z',
  },
  timeline: [
    {
      id: '1',
      from: null,
      to: 'draft',
      reason: null,
      providerReason: null,
      actor: { type: 'user', id: 'user_sam', name: 'Sam Patel' },
      at: '2026-03-02T08:55:00.000Z',
    },
    {
      id: '2',
      from: 'checking',
      to: 'in_review',
      reason: 'INFO_REQUEST_UNKNOWN',
      providerReason: 'proof_of_address',
      actor: { type: 'system', id: null, name: null },
      at: '2026-03-02T09:05:00.000Z',
    },
  ],
  actions: { approve: allowed, reject: allowed },
  // A reviewer does not read the audit log
  auditTrail: null,
}

/** The same application, rejected by someone else while the screen was open. */
const rejectedElsewhere: KycApplicationDetail = {
  ...waiting,
  application: {
    ...waiting.application,
    state: 'rejected',
    version: 6,
    outcomeReason: 'SUSPECTED_FRAUD',
    retryAllowed: false,
    decidedAt: '2026-03-02T09:10:00.000Z',
  },
  timeline: [
    ...waiting.timeline,
    {
      id: '3',
      from: 'in_review',
      to: 'rejected',
      reason: 'SUSPECTED_FRAUD',
      providerReason: null,
      actor: { type: 'operator', id: 'user_morgan', name: 'Morgan Diaz' },
      at: '2026-03-02T09:10:00.000Z',
    },
  ],
  actions: {
    approve: refused('KYC_APPLICATION_NOT_IN_REVIEW', 'rejected'),
    reject: refused('KYC_APPLICATION_NOT_IN_REVIEW', 'rejected'),
  },
}

/** The same application, approved by the person looking. */
const approved: KycApplicationDetail = {
  ...rejectedElsewhere,
  application: {
    ...rejectedElsewhere.application,
    state: 'approved',
    outcomeReason: null,
  },
  timeline: [
    ...waiting.timeline,
    {
      id: '3',
      from: 'in_review',
      to: 'approved',
      reason: null,
      providerReason: null,
      actor: { type: 'operator', id: 'user_riley', name: 'Riley Chen' },
      at: '2026-03-02T09:10:00.000Z',
    },
  ],
  actions: {
    approve: refused('KYC_APPLICATION_NOT_IN_REVIEW', 'approved'),
    reject: refused('KYC_APPLICATION_NOT_IN_REVIEW', 'approved'),
  },
}

const me = (roles: Role[]): Me => ({
  user: {
    id: 'user_riley',
    name: 'Riley Chen',
    email: 'riley.chen@example.org',
    twoFactorEnabled: true,
  },
  roles,
  permissions: permissionsFor(roles),
  credentialKind: 'session',
  sessionExpiresAt: '2030-01-01T00:00:00.000Z',
  stepUpEnforced: true,
})

function renderDetail(
  detail: KycApplicationDetail,
  viewer: Me = me(['ops_reviewer'])
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, viewer)
  client.setQueryData(
    kycApplicationQueryOptions(APPLICATION_ID).queryKey,
    detail
  )
  // The home's counts, as if the person had opened it before
  client.setQueryData(opsOverviewQueryOptions().queryKey, {
    emergencyStop: { on: false, changedAt: null },
  })
  // As in the app: one live region around the screen, always mounted
  const rendered = render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <KycDetail applicationId={APPLICATION_ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
  return { ...rendered, client }
}

/** Whether the home's counts are marked to be asked for again. */
const homeIsStale = (client: QueryClient) =>
  client.getQueryState(opsOverviewQueryOptions().queryKey)?.isInvalidated

const liveRegion = () =>
  document.querySelector<HTMLElement>('[data-slot="live-region"]')!

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const problem = (status: number, code: string, detail: string) =>
  json({ type: 'about:blank', title: 'Conflict', status, code, detail }, status)

const approveButton = () => screen.getByRole('button', { name: 'Approve' })
const rejectButton = () => screen.getByRole('button', { name: 'Reject' })

/** The requests the screen sent, as method and path. */
const sent = () =>
  fetchMock.mock.calls.map(([input]) => {
    const request = input as Request
    return `${request.method} ${new URL(request.url).pathname}`
  })

const DECISION = `POST /api/ops/v1/kyc/applications/${APPLICATION_ID}/decision`
const READ = `GET /api/ops/v1/kyc/applications/${APPLICATION_ID}`

async function approve() {
  await userEvent.click(approveButton())
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }))
}

async function rejectWith(reason: RegExp) {
  await userEvent.click(rejectButton())
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(
    within(dialog).getByRole('combobox', { name: /Why it is rejected/ })
  )
  await userEvent.click(await screen.findByRole('option', { name: reason }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }))
}

describe('KycDetail: what a reviewer reads', () => {
  it('shows who applied, the answers, and what the provider found in words', () => {
    renderDetail(waiting)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Sam Patel'
    )
    expect(screen.getAllByText('In review').length).toBeGreaterThan(0)
    // The answers, each in words
    expect(screen.getByText('Portugal')).toBeVisible()
    expect(screen.getByText('Self-employed')).toBeVisible()
    expect(screen.getByText('Income from a business')).toBeVisible()
    expect(screen.getByText('Yes')).toBeVisible()
    expect(screen.getByText('Not asked')).toBeVisible()
    // The provider's result in words, never as a code alone
    const found = screen.getByRole('region', {
      name: 'What the provider found',
    })
    expect(
      within(found).getByText(
        'The provider asked for something this product has no question for.'
      )
    ).toBeVisible()
    expect(within(found).getByText('proof_of_address')).toBeVisible()
    expect(within(found).queryByText('INFO_REQUEST_UNKNOWN')).toBeNull()
    expect(screen.getByText('mock_kyc_1')).toBeVisible()
  })

  it('marks an applicant who says they are politically exposed, and no other', () => {
    const { unmount } = renderDetail(waiting)
    const row = screen.getByText('Politically exposed').closest('div')!
    // Marked for the eye, and in words for everyone
    expect(within(row).getByText('Yes')).toHaveClass('bg-warning-10')
    expect(
      within(row).getByText(
        'A politically exposed person calls for a closer look.'
      )
    ).toBeVisible()
    unmount()
    renderDetail({
      ...waiting,
      application: {
        ...waiting.application,
        answers: { ...waiting.application.answers, politicallyExposed: false },
      },
    })
    const plain = screen.getByText('Politically exposed').closest('div')!
    expect(within(plain).getByText('No')).not.toHaveClass('bg-warning-10')
    expect(screen.queryByText(/calls for a closer look/)).toBeNull()
  })

  it('says why it waits: first what they said of themselves, then the provider', () => {
    const [draft, referred] = waiting.timeline
    const cameFor = (reason: string, politicallyExposed: boolean) => {
      const { unmount } = renderDetail({
        ...waiting,
        application: {
          ...waiting.application,
          answers: { ...waiting.application.answers, politicallyExposed },
        },
        timeline: [draft, { ...referred, reason, providerReason: null }],
      })
      const standing = screen.getByText(/It has waited since/).textContent
      const found = screen.getByRole('region', {
        name: 'What the provider found',
      }).textContent
      unmount()
      return { standing, found }
    }

    const passed = cameFor('DECLARED_EXPOSED', true)
    expect(passed.standing).toMatch(
      /^They say they are politically exposed\. It has waited since/
    )
    expect(passed.found).toContain('The check passed.')
    expect(passed.found).not.toContain('exposed')

    const both = cameFor('FACE_NOT_MATCHED', true)
    expect(both.standing).toMatch(
      /^They say they are politically exposed\. The face does not match the photo in the document\. It has/
    )
    expect(both.found).toContain('The face does not match')

    const { standing } = cameFor('DOCUMENT_UNREADABLE', false)
    expect(standing).toMatch(/^The document could not be read\. It has waited/)
  })

  it('tells every move on the timeline, with why and who', () => {
    renderDetail(rejectedElsewhere)
    const timeline = screen.getByRole('region', { name: 'Timeline' })
    expect(timeline).toHaveTextContent('By the customer.')
    expect(timeline).toHaveTextContent('By Morgan Diaz.')
    expect(timeline).toHaveTextContent(
      "In the provider's words: proof_of_address."
    )
    expect(timeline).toHaveTextContent('Fraud is suspected.')
  })

  it('says what was decided, by whom, and what the person is told', () => {
    renderDetail(rejectedElsewhere)
    expect(document.body).toHaveTextContent(/Rejected by Morgan Diaz/)
    expect(document.body).toHaveTextContent('They cannot apply again.')
    expect(document.body).toHaveTextContent('The customer is not told why.')
  })

  it('shows the audit trail to a role that reads the audit log, and a line to others', () => {
    const { unmount } = renderDetail(waiting)
    expect(
      within(screen.getByRole('region', { name: 'Audit trail' })).getByText(
        'Your role does not read the audit log.'
      )
    ).toBeVisible()
    unmount()

    renderDetail(
      {
        ...waiting,
        auditTrail: {
          entries: [
            {
              id: '9',
              at: '2026-03-02T09:00:00.000Z',
              actor: { type: 'user', id: 'user_sam', name: 'Sam Patel' },
              action: 'onboarding.application.submitted',
              severity: 'medium',
              trigger: 'api',
              requestId: 'req_1',
              changes: [
                {
                  field: 'state',
                  label: 'State',
                  before: 'draft',
                  after: 'submitted',
                },
              ],
            },
          ],
          truncated: false,
        },
      },
      me(['auditor'])
    )
    const trail = screen.getByRole('region', { name: 'Audit trail' })
    expect(
      within(trail).getByRole('link', {
        name: 'Identity application submitted',
      })
    ).toBeVisible()
    expect(within(trail).getByText(/by Sam Patel/)).toBeVisible()
    expect(within(trail).getByText('Draft to submitted')).toBeVisible()
  })
})

describe('KycDetail: actions the gate does not allow', () => {
  it('says whose it is and why it waits, then the decision, what matters for it, and the past at the end', () => {
    renderDetail(waiting)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Identity review, Sam Patel$/
    )
    expect(
      screen.getByText(
        /^They say they are politically exposed\. The provider asked for something this product has no question for\. It has waited since /
      )
    ).toBeVisible()
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'Decision',
      'The answers',
      'What the provider found',
      'Customer',
      'Check',
      'Timeline',
      'Audit trail',
    ])
  })

  it('offers both to a reviewer on an application in review', () => {
    renderDetail(waiting)
    expect(approveButton()).toBeEnabled()
    expect(rejectButton()).toBeEnabled()
  })

  it('has no place for a decision on an application that was decided', () => {
    renderDetail(rejectedElsewhere)
    expect(screen.queryByRole('region', { name: 'Decision' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull()
  })

  it('shows an auditor no buttons, and the reason instead', () => {
    renderDetail(
      {
        ...waiting,
        actions: {
          approve: refused('KYC_DECIDE_NOT_PERMITTED'),
          reject: refused('KYC_DECIDE_NOT_PERMITTED'),
        },
      },
      me(['auditor'])
    )
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull()
    expect(
      screen.getByText(
        'Your role can look at identity reviews but cannot decide them.'
      )
    ).toBeVisible()
  })
})

describe('KycDetail: a decision that goes through', () => {
  it('asks before approving, sends the version seen, and shows the answer', async () => {
    fetchMock.mockImplementation(async () => json(approved))
    const { client } = renderDetail(waiting)
    expect(homeIsStale(client)).toBe(false)

    await approve()

    expect(
      await screen.findByText(
        'Approved. The customer is verified and can move money.'
      )
    ).toBeVisible()
    const [post] = fetchMock.mock.calls[0] as [Request]
    expect(await post.clone().json()).toEqual({
      decision: 'approve',
      expectedVersion: 5,
    })
    expect(post.headers.get('idempotency-key')).toBeTruthy()
    expect(sent()).toEqual([DECISION])
    await waitFor(() => expect(approveButton()).toBeDisabled())
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Decision' })).toHaveFocus()
    )
    // The home counts it no more
    expect(homeIsStale(client)).toBe(true)
  })

  it('rejects with a reason from the fixed list', async () => {
    fetchMock.mockImplementation(async () => json(rejectedElsewhere))
    const { client } = renderDetail(waiting)

    await rejectWith(/^Fraud is suspected/)

    expect(
      await screen.findByText(
        'Rejected. The customer sees that the application was declined.'
      )
    ).toBeVisible()
    const [post] = fetchMock.mock.calls[0] as [Request]
    expect(await post.clone().json()).toEqual({
      decision: 'reject',
      reason: 'SUSPECTED_FRAUD',
      expectedVersion: 5,
    })
    expect(homeIsStale(client)).toBe(true)
  })

  it('asks for a reason before anything is sent', async () => {
    renderDetail(waiting)
    await userEvent.click(rejectButton())
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Reject' })
    )
    expect(
      await within(dialog).findByText('Choose why it is rejected.')
    ).toBeVisible()
    expect(sent()).toEqual([])
  })

  it('says for each reason whether the person may apply again', async () => {
    renderDetail(waiting)
    await userEvent.click(rejectButton())
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('combobox', { name: /Why it is rejected/ })
    )
    expect(
      await screen.findByRole('option', {
        name: 'The document could not be read (can apply again)',
      })
    ).toBeVisible()
    expect(
      screen.getByRole('option', { name: 'Fraud is suspected (final)' })
    ).toBeVisible()
  })
})

describe('KycDetail: a write on an old copy', () => {
  it('loads the application again, says it was decided meanwhile, and asks nothing more', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      .mockResolvedValueOnce(json(rejectedElsewhere))
    renderDetail(waiting)

    await approve()

    const notice = await screen.findByText(
      /This application was rejected while you were looking at it/
    )
    expect(notice).toHaveTextContent('There is nothing left to decide.')
    expect(sent()).toEqual([DECISION, READ])
    await waitFor(() => expect(approveButton()).toBeDisabled())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sent().filter((line) => line.startsWith('POST'))).toHaveLength(1)
  })

  it('asks the person to decide again when it still waits for a reviewer', async () => {
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'STALE_RECORD', 'This changed since you loaded it.')
      )
      .mockResolvedValueOnce(
        json({
          ...waiting,
          application: { ...waiting.application, version: 6 },
        })
      )
    renderDetail(waiting)

    await rejectWith(/^The document could not be read/)

    expect(
      await screen.findByText(
        'This changed while you were looking at it. The latest version is shown now. Check it, then decide again.'
      )
    ).toBeVisible()
    expect(rejectButton()).toBeEnabled()
  })
})

describe('KycDetail: a business refusal', () => {
  it('shows the reason the server gave, and sends nothing again', async () => {
    const detail = 'This application is not waiting for a reviewer.'
    fetchMock
      .mockResolvedValueOnce(
        problem(409, 'KYC_APPLICATION_NOT_IN_REVIEW', detail)
      )
      .mockResolvedValue(json(approved))
    renderDetail(waiting)

    await approve()

    expect(await screen.findByText(detail)).toBeVisible()
    expect(liveRegion()).toHaveTextContent(detail)
    expect(sent().filter((line) => line.startsWith('POST'))).toHaveLength(1)
  })
})
