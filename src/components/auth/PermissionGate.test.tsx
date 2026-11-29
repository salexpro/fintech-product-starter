import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { PERMISSIONS } from '~domain/authz/permissions'
import { permissionsFor } from '~domain/authz/permissions'
import { ROLES, type Role } from '~domain/authz/roles'
import type { Me } from '~lib/api/types'

import { PermissionGate } from './PermissionGate'
import { meQueryKey } from './use-me'

// The gate reads the cache. Nothing here may reach the network.
vi.stubGlobal(
  'fetch',
  vi.fn(() => new Promise(() => {}))
)

const me = (roles: Role[]): Me => ({
  user: {
    id: 'u_1',
    name: 'Riley Chen',
    email: 'riley.chen@example.org',
    twoFactorEnabled: true,
  },
  roles,
  permissions: permissionsFor(roles),
  credentialKind: 'session',
  sessionExpiresAt: '2026-01-01T00:00:00.000Z',
  stepUpEnforced: true,
})

function renderGate(children: ReactNode, viewer?: Me) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (viewer) client.setQueryData(meQueryKey, viewer)
  return render(
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

describe('PermissionGate', () => {
  it('shows its children to someone who holds the permission', () => {
    renderGate(
      <PermissionGate permission="ops:roles:assign">
        <button>Change role</button>
      </PermissionGate>,
      me(['ops_admin'])
    )
    expect(screen.getByRole('button', { name: 'Change role' })).toBeVisible()
  })

  it('shows nothing to someone who does not', () => {
    renderGate(
      <PermissionGate permission="ops:roles:assign">
        <button>Change role</button>
      </PermissionGate>,
      me(['ops_reviewer'])
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows the fallback instead, when given one', () => {
    renderGate(
      <PermissionGate permission="ops:roles:assign" fallback={<p>Read only</p>}>
        <button>Change role</button>
      </PermissionGate>,
      me(['auditor'])
    )
    expect(screen.getByText('Read only')).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('fails closed while the permissions are not known', () => {
    renderGate(
      <PermissionGate permission="ops:users:read" fallback={<p>Read only</p>}>
        <p>Secret list</p>
      </PermissionGate>
    )
    expect(screen.queryByText('Secret list')).toBeNull()
    expect(screen.getByText('Read only')).toBeVisible()
  })

  it.each(
    ROLES.flatMap((role) =>
      PERMISSIONS.map((permission) => [role, permission] as const)
    )
  )('agrees with the matrix for %s and %s', (role, permission) => {
    renderGate(
      <PermissionGate permission={permission}>
        <p>Allowed</p>
      </PermissionGate>,
      me([role])
    )
    expect(screen.queryByText('Allowed') !== null).toBe(
      permissionsFor([role]).includes(permission)
    )
  })
})
