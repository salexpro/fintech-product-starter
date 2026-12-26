import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { APPROVAL_GATE_MESSAGES } from '~domain/approvals/gate'
import { PROVIDER_MAY_HAVE_WARNING } from '~domain/transfers/ops-gate'
import { meQueryKey } from '~components/auth/use-me'
import type { Me } from '~lib/api/types'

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

function renderAs(id: string, roles: Role[], approval: Approval) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  const me: Me = {
    user: { id, name: id, email: `${id}@example.org`, twoFactorEnabled: true },
    roles,
    permissions: permissionsFor(roles),
    credentialKind: 'session',
    sessionExpiresAt: '2030-01-01T00:00:00.000Z',
    stepUpEnforced: false,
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
    expect(
      screen.getByRole('heading', { level: 1, name: pending.title })
    ).toBeVisible()
    for (const text of [
      /120\.17/,
      /Kofi Mensah/,
      'Morgan Diaz',
      'Confirmed with the provider',
      pending.effect,
      PROVIDER_MAY_HAVE_WARNING,
    ]) {
      expect(screen.getByText(text)).toBeVisible()
    }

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

  it('shows an auditor no buttons', () => {
    renderAs('avery', ['auditor'], pending)
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull()
  })
})
