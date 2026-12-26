import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { meQueryKey } from '~components/auth/use-me'
import { permissionsFor } from '~domain/authz/permissions'
import { QUERY_DEFAULTS } from '~lib/api/query-policy'
import type { Me } from '~lib/api/types'

import { ApiKeyDetail } from './ApiKeyDetail'

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const KEY = {
  id: '5d0c7a1e-2b3f-4a86-9c57-1f0e8d7b6a42',
  name: 'Accounting system',
  prefix: 'ak_abcdefabcdef',
  scopes: ['transfers:read'],
  state: 'active',
  createdBy: { id: 'user_morgan', name: 'Morgan Diaz' },
  createdAt: '2026-03-02T09:00:00.000Z',
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  previousValidUntil: null,
  version: 1,
  actions: { rotate: { allowed: true }, revoke: { allowed: true } },
}
const closed = {
  allowed: false,
  reason: 'API_KEY_REVOKED',
  message: 'This key is revoked.',
}
const REVOKED = {
  ...KEY,
  state: 'revoked',
  revokedAt: '2026-03-02T10:00:00.000Z',
  version: 2,
  actions: { rotate: closed, revoke: closed },
}
const trailOf = (...actions: string[]) => ({
  truncated: false,
  entries: actions.map((action, index) => ({
    id: String(index),
    at: '2026-03-02T09:00:00.000Z',
    actor: { type: 'operator', id: 'user_morgan', name: 'Morgan Diaz' },
    action,
    severity: 'high',
    trigger: 'api',
    requestId: null,
    changes: [],
  })),
})
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  })

const trail = () =>
  within(screen.getByRole('region', { name: 'Audit trail' })).getAllByRole(
    'listitem'
  )

describe('ApiKeyDetail', () => {
  it('has a revoked key with the row the audit log got for it', async () => {
    let isRevoked = false
    vi.stubGlobal('fetch', async ({ method }: Request) => {
      // The answer to a write is the key, without a trail
      if (method === 'POST') {
        isRevoked = true
        return json(REVOKED)
      }
      const made = 'integrations.api_key.created'
      return json(
        isRevoked
          ? {
              ...REVOKED,
              auditTrail: trailOf(made, 'integrations.api_key.revoked'),
            }
          : { ...KEY, auditTrail: trailOf(made) }
      )
    })
    // What is kept counts as fresh for as long as in the app
    const client = new QueryClient({ defaultOptions: QUERY_DEFAULTS })
    const me: Me = {
      user: {
        id: 'user_morgan',
        name: 'Morgan Diaz',
        email: 'morgan.diaz@example.org',
        twoFactorEnabled: true,
      },
      roles: ['ops_admin'],
      permissions: permissionsFor(['ops_admin']),
      credentialKind: 'session',
      sessionExpiresAt: '2030-01-01T00:00:00.000Z',
      stepUpEnforced: false,
    }
    client.setQueryData(meQueryKey, me)
    render(
      <QueryClientProvider client={client}>
        <LiveRegion>
          <ApiKeyDetail keyId={KEY.id} />
        </LiveRegion>
      </QueryClientProvider>
    )
    const revoke = { name: /^Revoke/ }
    const button = await screen.findByRole('button', revoke)
    expect(trail()).toHaveLength(1)
    await userEvent.click(button)
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', revoke))
    await vi.waitFor(() => expect(trail()).toHaveLength(2))
  })
})
