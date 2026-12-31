import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { APPROVAL_GATE_MESSAGES } from '~domain/approvals/gate'
import { PROVIDER_MAY_HAVE_WARNING } from '~domain/transfers/ops-gate'
import { meQueryKey } from '~components/auth/use-me'
import type { Me } from '~lib/api/types'
import { answersPrompts, wantsCode } from '~test/support/code-prompt'

import { ApprovalDetail } from './ApprovalDetail'
import { approvalQueryOptions, type Approval } from './approvals-query'

const ID = 'a9000000-0000-4000-8000-000000000001'

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

const pending: Approval = {
  id: ID,
  state: 'pending',
  action: 'transfer.resolve',
  title: 'Mark failed: a parked withdrawal',
  effect: 'Mark it failed and give the money back. The lock is undone.',
  noteLabel: 'Confirmed with the provider',
  because: null,
  hold: null,
  warning: PROVIDER_MAY_HAVE_WARNING,
  asset: 'ACUSD',
  amount: '120.170000',
  customerId: 'c0ffee00-0000-4000-8000-000000000001',
  aboutName: 'Kofi Mensah',
  subject: { type: 'transfer', id: 'b5d7c1e2-0000-4000-8000-000000000001' },
  about: { userId: 'kofi', name: 'Kofi Mensah', email: 'kofi@example.org' },
  requestedBy: { id: 'morgan', name: 'Morgan Diaz' },
  requestedAt: '2026-03-02T09:00:00.000Z',
  expiresAt: '2026-03-05T09:00:00.000Z',
  closedAt: null,
  closedBy: null,
  lapseReason: null,
  someoneCanApprove: true,
  version: 1,
  timeline: [],
  actions: { approve: { allowed: true }, decline: { allowed: true } },
  auditTrail: null,
}

function renderAs(
  id: string,
  roles: Role[],
  approval: Approval,
  stepUpEnforced = false
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const me: Me = {
    user: { id, name: id, email: `${id}@example.org`, twoFactorEnabled: true },
    roles,
    permissions: permissionsFor(roles),
    credentialKind: 'session',
    sessionExpiresAt: '2030-01-01T00:00:00.000Z',
    stepUpEnforced,
  }
  client.setQueryData(meQueryKey, me)
  client.setQueryData(approvalQueryOptions(ID).queryKey, approval)
  render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <ApprovalDetail approvalId={ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
}

describe('ApprovalDetail', () => {
  it('tells the second person what will happen, how much, who asked and why', async () => {
    renderAs('riley', ['ops_reviewer'], pending)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Mark failed: a parked withdrawal of 120\.17 ACUSD, Kofi Mensah$/
    )
    expect(
      screen.getByText('Morgan Diaz asked for a second person.')
    ).toBeVisible()
    // What approving does, and what can go wrong, over the buttons
    const decision = screen.getByRole('region', { name: 'Decision' })
    for (const text of [pending.effect, PROVIDER_MAY_HAVE_WARNING]) {
      expect(within(decision).getByText(text)).toBeVisible()
    }
    const asked = screen.getByRole('region', { name: 'What was asked for' })
    expect(asked).toHaveTextContent(/Asked for byMorgan Diaz/)
    expect(asked).toHaveTextContent(/WhyConfirmed with the provider/)
    expect(
      within(asked).getByRole('link', { name: 'Open the transfer' })
    ).toHaveAttribute('href', `/ops/transfers/${pending.subject.id}`)
    expect(
      screen.getByRole('link', { name: 'All their transfers' })
    ).toHaveAttribute(
      'href',
      `/ops/transfers?view=all&customer=${pending.customerId}`
    )

    // And once more, before it is sent
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ...pending,
          state: 'approved',
          version: 2,
          closedAt: '2026-03-02T10:00:00.000Z',
          closedBy: { id: 'riley', name: 'Riley Chen' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(pending.effect)
    expect(dialog).toHaveTextContent(PROVIDER_MAY_HAVE_WARNING)
    expect(fetchMock).not.toHaveBeenCalled()
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Approve' })
    )
    expect(
      await screen.findByText('Riley Chen approved it, and it is done.')
    ).toBeVisible()
  })

  it('says why the payment was held that a release would let go, as its own page does', () => {
    renderAs('riley', ['ops_reviewer'], {
      ...pending,
      action: 'hold.release',
      title: 'Release a hold',
      noteLabel: 'False match',
      warning: null,
      subject: { type: 'screening_hold', id: pending.subject.id },
      hold: {
        reason: 'SCREENING_COUNTERPARTY_WATCHED',
        reasonLabel: 'Watched counterparty',
        details: {
          provider: { list: 'fraud_reports', listedAs: 'Example Giveaway' },
        },
        declared: {
          heldBy: 'self_hosted',
          providerName: null,
          recipient: 'self',
          recipientName: null,
        },
      },
    })
    expect(
      screen.getByRole('region', { name: 'What the check found' })
    ).toHaveTextContent(
      "ReasonWatched counterparty SCREENING_COUNTERPARTY_WATCHEDListFraud reportsOn the list asExample GiveawayDeclared asKofi Mensah's own wallet"
    )
  })

  it('keeps what it says of the hold once the request is approved', async () => {
    const hold = {
      reason: 'SCREENING_COUNTERPARTY_WATCHED',
      reasonLabel: 'Watched counterparty',
      details: {},
      declared: {
        heldBy: 'self_hosted',
        providerName: null,
        recipient: 'other',
        recipientName: 'Sam Rivers',
      },
    } as const
    renderAs('riley', ['ops_reviewer'], { ...pending, hold })
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ...pending,
          state: 'approved',
          version: 2,
          closedAt: '2026-03-02T10:00:00.000Z',
          closedBy: { id: 'riley', name: 'Riley Chen' },
          // The answer of a write is kept, so it has no name of anyone
          hold: {
            ...hold,
            declared: { ...hold.declared, recipientName: null },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Approve',
      })
    )
    await screen.findByText('Riley Chen approved it, and it is done.')
    expect(screen.getByText("Sam Rivers' wallet")).toBeVisible()
  })

  it('says nothing of a check for any other request', () => {
    renderAs('riley', ['ops_reviewer'], pending)
    expect(
      screen.queryByRole('region', { name: 'What the check found' })
    ).toBeNull()
  })

  it('goes by the name of a business, with the person who applied beside it', () => {
    renderAs('riley', ['ops_reviewer'], {
      ...pending,
      aboutName: 'Harbour Goods',
    })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /, Harbour Goods$/
    )
    expect(screen.getByRole('region', { name: 'Customer' })).toHaveTextContent(
      /BusinessHarbour GoodsApplicantKofi Mensah/
    )
  })

  describe('the code for an approval', () => {
    const prompt = answersPrompts()
    const approve = async (approval: Approval) => {
      fetchMock
        .mockResolvedValueOnce(wantsCode('ops:approval:decide'))
        .mockImplementation(() => new Promise(() => {}))
      renderAs('riley', ['ops_admin'], approval, true)
      await userEvent.click(screen.getByRole('button', { name: /^Approve/ }))
      const dialog = await screen.findByRole('dialog')
      await userEvent.click(
        within(dialog).getByRole('button', { name: /^Approve/ })
      )
      await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1))
      return prompt.mock.calls[0][0]
    }

    it('is asked for this request, in words that say what is done, how much, for whom, who asked and why', async () => {
      expect(await approve(pending)).toEqual({
        scope: 'ops:approval:decide',
        request: { params: { approvalId: ID }, body: { expectedVersion: 1 } },
        approval: {
          title: 'Mark failed: a parked withdrawal of 120.17 ACUSD',
          facts: [
            { label: 'Customer', value: 'Kofi Mensah' },
            { label: 'Asked for by', value: 'Morgan Diaz' },
            { label: 'Why', value: 'Confirmed with the provider' },
          ],
        },
      })
    })

    it('names the person and no amount, when it is about a role', async () => {
      const { approval } = await approve({
        ...pending,
        action: 'role.grant',
        title: 'Give a staff role',
        asset: null,
        amount: null,
        customerId: null,
        noteLabel: null,
        warning: null,
      })
      expect(approval).toEqual({
        title: 'Give a staff role',
        facts: [
          { label: 'Person', value: 'Kofi Mensah' },
          { label: 'Asked for by', value: 'Morgan Diaz' },
        ],
      })
    })
  })

  it('lets the person who asked withdraw, and says why they cannot approve', () => {
    renderAs('morgan', ['ops_admin'], {
      ...pending,
      someoneCanApprove: false,
      actions: {
        approve: {
          allowed: false,
          reason: 'APPROVAL_OWN_REQUEST',
          message: APPROVAL_GATE_MESSAGES.APPROVAL_OWN_REQUEST,
        },
        decline: { allowed: true },
      },
    })
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    expect(
      screen.getByText(APPROVAL_GATE_MESSAGES.APPROVAL_OWN_REQUEST)
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeEnabled()
    expect(screen.getByText(/Nobody else can approve this now/)).toBeVisible()
  })

  it('has no customer for a role, and no decision for a request that ended', () => {
    renderAs('riley', ['ops_admin'], {
      ...pending,
      action: 'role.grant',
      title: 'Give a staff role',
      amount: null,
      asset: null,
      customerId: null,
      subject: { type: 'user', id: 'kofi' },
      state: 'declined',
      closedAt: '2026-03-02T10:00:00.000Z',
      closedBy: { id: 'morgan', name: 'Morgan Diaz' },
    })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Give a staff role$/
    )
    expect(
      screen.getByText('Morgan Diaz declined it. Nothing was changed.')
    ).toBeVisible()
    expect(screen.getByRole('region', { name: 'User' })).toHaveTextContent(
      /Kofi Mensah/
    )
    expect(screen.queryByRole('region', { name: 'Customer' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Decision' })).toBeNull()
  })

  it('shows an auditor no buttons', () => {
    renderAs('avery', ['auditor'], pending)
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull()
  })
})
