import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useAnnounce } from '@acme/ui'
import type { Me } from '~lib/api/types'

import { AppProviders } from './AppProviders'

// Nothing here may reach the network
vi.stubGlobal(
  'fetch',
  vi.fn(() => new Promise(() => {}))
)

const me = {
  user: {
    id: 'u_1',
    name: 'Jordan Lee',
    email: 'j@example.org',
    twoFactorEnabled: true,
  },
  roles: ['customer'],
  permissions: [],
  credentialKind: 'session',
  sessionExpiresAt: '2026-01-01T00:00:00.000Z',
  stepUpEnforced: true,
} as unknown as Me

function Removal() {
  const announce = useAnnounce()
  return (
    <button type="button" onClick={() => announce('Address removed.')}>
      Remove
    </button>
  )
}

describe('AppProviders', () => {
  it('mounts the one live region every screen announces through', () => {
    render(
      <AppProviders me={me}>
        <Removal />
      </AppProviders>
    )
    const regions = document.querySelectorAll('[aria-live="polite"]')
    expect(regions).toHaveLength(1)
    act(() => screen.getByRole('button', { name: 'Remove' }).click())
    expect(regions[0]).toHaveTextContent('Address removed.')
  })
})
