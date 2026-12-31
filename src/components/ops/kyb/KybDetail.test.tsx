import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { meQueryKey } from '~components/auth/use-me'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { kybActionGate } from '~domain/business/ops-gate'
import type { CheckOutcome } from '~domain/business/sandbox'
import type { Me } from '~lib/api/types'

import {
  kybApplicationQueryOptions,
  type KybApplicationDetail,
} from './kyb-query'
import { KybDetail } from './KybDetail'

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

const personWith = (
  name: string,
  outcome: CheckOutcome,
  reason: string | null = null
) => ({
  id: crypto.randomUUID(),
  name,
  country: 'PT' as const,
  shareBps: 5_000,
  control: null,
  isDirector: false,
  isSeniorManager: false,
  isApplicant: false,
  authority: null,
  politicallyExposed: false,
  throughCompany: false,
  isOwner: true,
  finding: { outcome, reason },
})

function detailWith(
  patch: {
    people?: KybApplicationDetail['application']['people']
    flags?: KybApplicationDetail['flags']
    changes?: KybApplicationDetail['changes']
    replacedCompanies?: KybApplicationDetail['replacedCompanies']
  } = {},
  roles: Role[] = ['ops_reviewer']
): KybApplicationDetail {
  const people = patch.people ?? [personWith('Marta Sol', 'clear')]
  const flags = patch.flags ?? []
  const outcomes = people.map(({ finding }) => finding!.outcome)
  return {
    application: {
      id: ID,
      customerId: '5e1c7a90-2b44-4c1d-8e6f-000000000002',
      userId: 'user_dana',
      legalName: 'Example Bakery Lda',
      country: 'PT',
      state: 'in_review',
      version: 6,
      createdAt: '2026-03-02T09:00:00.000Z',
      updatedAt: '2026-03-02T09:05:00.000Z',
      applicant: { name: 'Dana Ortiz', email: 'dana.ortiz@example.org' },
      company: {
        legalName: 'Example Bakery Lda',
        legalForm: 'private_limited',
        registrationNumber: 'DEMO-PT-1001',
        country: 'PT',
        registeredAddress: '1 Example Street, Lisbon',
        activity: 'food_and_drink',
      },
      companyFinding: { outcome: 'clear', reason: null },
      people,
      thresholdBps: 2_500,
      noOwnerReason: null,
      requestedChange: null,
      decisionReason: null,
      retryAllowed: false,
      providerReference: 'mock_kyb_1',
      submissions: 1,
      submittedAt: '2026-03-02T09:00:00.000Z',
      decidedAt: null,
      purgedAt: null,
    },
    flags,
    replacedCompanies: patch.replacedCompanies ?? [],
    changes: patch.changes ?? null,
    approvalNeedsReason: flags.length > 0 || outcomes.includes('refer'),
    timeline: [
      {
        id: '1',
        from: 'checking',
        to: 'in_review',
        reason: 'CHECKS_REPORTED',
        actor: { type: 'system', id: null, name: null },
        at: '2026-03-02T09:05:00.000Z',
      },
    ],
    actions: kybActionGate({
      application: { state: 'in_review' },
      outcomes,
      permissions: permissionsFor(roles),
      actorId: 'user_riley',
      applicantUserId: 'user_dana',
    }),
    auditTrail: null,
  }
}

function renderDetail(
  detail: KybApplicationDetail,
  roles: Role[] = ['ops_reviewer'],
  demo = false
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const me: Me = {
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
  }
  client.setQueryData(meQueryKey, me)
  client.setQueryData(kybApplicationQueryOptions(ID).queryKey, detail)
  render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <KybDetail applicationId={ID} demo={demo} />
      </LiveRegion>
    </QueryClientProvider>
  )
}

const button = (name: string) => screen.getByRole('button', { name })

/** The bodies of the decisions the screen sent. */
const decisions = () =>
  Promise.all(
    fetchMock.mock.calls
      .map(([input]) => input as Request)
      .filter(({ method }) => method === 'POST')
      .map((request) => request.clone().json())
  )

describe('KybDetail', () => {
  it('says whose business it is, then the decision, what matters for it, and the past at the end', () => {
    const detail = detailWith({
      people: [
        { ...personWith('Otto Lind', 'clear', null), politicallyExposed: true },
      ],
    })
    renderDetail(detail)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      `Business review, ${detail.application.legalName}`
    )
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'Decision',
      'What to look at',
      'The company',
      'The people behind it',
      'Customer',
      'Application',
      'Timeline',
      'Audit trail',
    ])
    // The people are a table, to compare them by eye
    const people = within(
      screen.getByRole('region', { name: 'The people behind it' })
    ).getByRole('table')
    expect(
      within(people)
        .getAllByRole('columnheader')
        .map((header) => header.textContent)
    ).toEqual(['Person', 'Share', 'Lives in', 'Check'])
    const [otto] = within(people).getAllByRole('rowheader')
    expect(otto).toHaveTextContent(/Otto Lind/)
    // What a reviewer must not read past
    expect(within(otto).getByText('Politically exposed')).toHaveClass(
      'bg-warning-10'
    )
  })

  it('says first what to look at: who failed, who was referred, and each flag', () => {
    renderDetail(
      detailWith({
        people: [
          personWith('Viktor Dane', 'failed', 'IDENTITY_NOT_CONFIRMED'),
          personWith('Otto Lind', 'refer', 'PEP_MATCH'),
          personWith('Hana Reyes', 'refer', 'POSSIBLE_LIST_MATCH'),
        ],
        flags: ['APPLICANT_NOT_DIRECTOR'],
      })
    )
    const look = screen.getByRole('region', { name: 'What to look at' })
    expect(look).toHaveTextContent('The check failed for Viktor Dane.')
    expect(look).toHaveTextContent('closer look at Otto Lind and Hana Reyes.')
    expect(look).toHaveTextContent('The applicant is not a director.')
    const people = screen.getByRole('region', { name: 'The people behind it' })
    expect(people).toHaveTextContent('The identity could not be confirmed.')
    expect(people).not.toHaveTextContent('IDENTITY_NOT_CONFIRMED')
  })

  it('closes the approval alone while a check failed, and says why', () => {
    renderDetail(detailWith({ people: [personWith('Viktor Dane', 'failed')] }))
    expect(button('Approve')).toBeDisabled()
    expect(
      screen.getByText(/A check failed, so this cannot be approved/)
    ).toBeVisible()
    expect(button('Ask for a change')).toBeEnabled()
    expect(button('Reject')).toBeEnabled()
  })

  it('approves a clear application with no reason asked', async () => {
    renderDetail(detailWith())
    await userEvent.click(button('Approve'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByRole('combobox')).toBeNull()
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Approve' })
    )
    await vi.waitFor(async () =>
      expect(await decisions()).toEqual([
        { decision: 'approve', expectedVersion: 6 },
      ])
    )
  })

  it('asks why before it approves something that was flagged', async () => {
    renderDetail(detailWith({ flags: ['UNDECLARED_SHARE'] }))
    await userEvent.click(button('Approve'))
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Approve' })
    await userEvent.click(confirm)
    expect(
      await within(dialog).findByText('Choose why it is approved.')
    ).toBeVisible()
    expect(await decisions()).toEqual([])

    await userEvent.click(within(dialog).getByRole('combobox'))
    await userEvent.click(
      await screen.findByRole('option', { name: /confirmed another way/ })
    )
    await userEvent.click(confirm)
    await vi.waitFor(async () =>
      expect(await decisions()).toEqual([
        {
          decision: 'approve',
          reason: 'DETAILS_CONFIRMED',
          expectedVersion: 6,
        },
      ])
    )
  })

  it('names what changed since the last sending', () => {
    renderDetail(
      detailWith({
        changes: {
          company: true,
          people: [
            { name: 'Viktor Dane', change: 'removed', fields: [] },
            {
              name: 'Dana Ortiz',
              change: 'changed',
              fields: ['country', 'isDirector', 'isSeniorManager'],
            },
          ],
        },
      })
    )
    const changes = screen.getByRole('region', {
      name: 'Changed since it was last sent',
    })
    expect(changes).toHaveTextContent('Another company was chosen.')
    expect(changes).toHaveTextContent('Viktor Dane was taken off the list.')
    expect(changes).toHaveTextContent(
      'Changed for Dana Ortiz: country and role.'
    )
  })

  it('names a company that was swapped, with what its check found', () => {
    renderDetail(
      detailWith({
        flags: ['COMPANY_REPLACED'],
        replacedCompanies: [
          {
            legalName: 'Example Studio Ltd',
            finding: { outcome: 'failed', reason: 'COMPANY_DISSOLVED' },
          },
        ],
      })
    )
    expect(
      screen.getByRole('region', { name: 'What to look at' })
    ).toHaveTextContent(
      'The applicant named Example Studio Ltd before, and its check failed. The register says the company no longer exists.'
    )
  })

  it.each([true, false])(
    'says who can make the change, only in the demo (%s)',
    async (demo) => {
      renderDetail(detailWith(), ['ops_reviewer'], demo)
      await userEvent.click(button('Ask for a change'))
      const dialog = await screen.findByRole('dialog')
      const words = within(dialog).queryByText(
        /In the demo, if you started this business/
      )
      if (demo) expect(words).toBeVisible()
      else expect(words).toBeNull()
    }
  )

  it('shows an auditor the application and no buttons', () => {
    renderDetail(detailWith({}, ['auditor']), ['auditor'])
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Example Bakery Lda'
    )
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.getByText(/cannot decide them/)).toBeVisible()
  })
})
