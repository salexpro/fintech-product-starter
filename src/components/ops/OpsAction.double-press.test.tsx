import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { LiveRegion, type ConfirmDialogProps } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import { meQueryKey } from '~components/auth/use-me'
import type { Me } from '~lib/api/types'

import { opsAction, OpsActions } from './OpsAction'

// A confirm dialog that stays on screen after it closed, as the real
// one does while it animates out, and whose button never locks: what
// OpsActions does with a second press then is its own.
vi.mock('@acme/ui', async (importOriginal) => {
  const ui = await importOriginal<typeof import('@acme/ui')>()
  const { useState } = await import('react')
  function LingeringConfirm({
    open,
    onOpenChange,
    onConfirm,
    confirmLabel,
  }: ConfirmDialogProps) {
    const [shown, setShown] = useState(open)
    if (open && !shown) setShown(true)
    if (!shown) return null
    return (
      <div role="dialog" aria-label="Confirm">
        <button
          type="button"
          onClick={async () => {
            await onConfirm()
            onOpenChange(false)
          }}
        >
          {confirmLabel}
        </button>
      </div>
    )
  }
  return { ...ui, ConfirmDialog: LingeringConfirm }
})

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

describe('OpsAction: a second press while the confirm closes', () => {
  it('sends nothing a second time', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    })
    client.setQueryData(meQueryKey, me)
    const send = vi.fn(async () => ({ id: 'tr_1', version: 4 }))
    render(
      <QueryClientProvider client={client}>
        <LiveRegion>
          <OpsActions
            record={{ id: 'tr_1', version: 3 }}
            refetch={async () => undefined}
            permission="ops:transfers:resolve"
            actions={[
              opsAction({
                id: 'fail',
                label: 'Fail',
                gate: { allowed: true },
                operationId: 'rejectHold',
                confirm: { title: 'Fail this transfer?' },
                send,
                success: 'Failed.',
              }),
            ]}
          />
        </LiveRegion>
      </QueryClientProvider>
    )

    await userEvent.click(screen.getByRole('button', { name: 'Fail' }))
    const confirm = () =>
      screen.getAllByRole('button', { name: 'Fail' }).at(-1)!
    await userEvent.click(confirm())
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))

    // The dialog is closing, and its button is pressed again
    await userEvent.click(confirm())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(send).toHaveBeenCalledTimes(1)
  })
})
