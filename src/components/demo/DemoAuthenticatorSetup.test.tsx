import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '~lib/api/errors'

const post = vi.hoisted(() => vi.fn())
const confirm = vi.hoisted(() => vi.fn())
const refresh = vi.hoisted(() => vi.fn())
vi.mock('~lib/api/client', () => ({ api: { POST: post } }))
vi.mock('~lib/auth/auth-client', () => ({
  authClient: { authenticator: { start: vi.fn(), confirm } },
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

import { DemoAuthenticatorSetup } from './DemoAuthenticatorSetup'

const URI =
  'otpauth://totp/Acme:visitor%40example.org?secret=JBSWY3DPEHPK3PXP&issuer=Acme'

function renderSetup() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <DemoAuthenticatorSetup />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  post.mockReset()
  post.mockResolvedValue({
    data: { uri: URI, manualKey: 'JBSWY3DPEHPK3PXP' },
  })
  confirm.mockReset()
  confirm.mockResolvedValue({ ok: true })
  refresh.mockReset()
})

describe('DemoAuthenticatorSetup, for a new customer of the demo', () => {
  it('skips the password the visitor never saw, and shows the key for their own app', async () => {
    const user = userEvent.setup()
    renderSetup()
    await user.click(
      screen.getByRole('button', { name: 'Set up an authenticator app' })
    )
    expect(post).toHaveBeenCalledWith('/api/demo/authenticator/setup')
    expect(screen.queryByLabelText('Your password')).toBeNull()
    expect(await screen.findByText('JBSW Y3DP EHPK 3PXP')).toBeVisible()
    await waitFor(() =>
      expect(screen.getByLabelText('Authenticator code')).toHaveFocus()
    )
  })

  it('turns it on with the first code from that app, as anyone would', async () => {
    const user = userEvent.setup()
    renderSetup()
    await user.click(
      screen.getByRole('button', { name: 'Set up an authenticator app' })
    )
    await screen.findByLabelText('Authenticator code')
    await user.keyboard('123456')
    await waitFor(() => expect(confirm).toHaveBeenCalledWith('123456'))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('says why, in the server words, when it cannot start', async () => {
    post.mockRejectedValue(
      new ApiError(409, {
        type: 'about:blank',
        title: 'Conflict',
        status: 409,
        code: 'DEMO_AUTHENTICATOR_SETUP_UNAVAILABLE',
        detail: 'Your authenticator app is set up already.',
      })
    )
    const user = userEvent.setup()
    renderSetup()
    await user.click(
      screen.getByRole('button', { name: 'Set up an authenticator app' })
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your authenticator app is set up already.'
    )
    expect(screen.queryByLabelText('Authenticator code')).toBeNull()
  })
})
