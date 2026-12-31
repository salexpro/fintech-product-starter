import { useQuery } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useAnnounce } from '@acme/ui'
import type { Me } from '~lib/api/types'
import { forgetOldPages, pagesAreOld, writeWasLost } from '~lib/after-write'

const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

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

  it('leaves the page on screen alone after a write, and drops the old pages on the way to the next', () => {
    render(<AppProviders me={me}>A page</AppProviders>)
    forgetOldPages()
    expect(router.refresh).not.toHaveBeenCalled()

    pagesAreOld()
    // It may show a key or codes that nobody can show again
    expect(router.refresh).not.toHaveBeenCalled()
    forgetOldPages()
    expect(router.refresh).toHaveBeenCalledOnce()
    // Once for each write, and not on every page after it
    forgetOldPages()
    expect(router.refresh).toHaveBeenCalledOnce()
  })

  it('asks again for what is on screen when a write got no answer', async () => {
    const read = vi.fn(async () => 'the list')
    function List() {
      return <p>{useQuery({ queryKey: ['list'], queryFn: read }).data}</p>
    }
    render(
      <AppProviders me={me}>
        <List />
      </AppProviders>
    )
    expect(await screen.findByText('the list')).toBeVisible()
    expect(read).toHaveBeenCalledOnce()
    act(() => writeWasLost())
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  })

  it('has a list read again after a write when it is opened again, as with the Back button', async () => {
    const read = vi.fn(async () => 'the list')
    function List() {
      const { data } = useQuery({
        queryKey: ['latest'],
        queryFn: read,
        staleTime: 60_000,
      })
      return <p>{data}</p>
    }
    const at = (isOpen: boolean) => (
      <AppProviders me={me}>{isOpen && <List />}</AppProviders>
    )
    const { rerender } = render(at(true))
    expect(await screen.findByText('the list')).toBeVisible()
    rerender(at(false))
    rerender(at(true))
    expect(read).toHaveBeenCalledOnce()

    rerender(at(false))
    act(() => pagesAreOld())
    // Nobody looks at it now, so nothing is asked
    expect(read).toHaveBeenCalledOnce()
    rerender(at(true))
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  })
})
