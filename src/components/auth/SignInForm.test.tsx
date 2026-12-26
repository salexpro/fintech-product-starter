import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
const signInWithPasskey = vi.hoisted(() => vi.fn())
vi.mock('~lib/auth/auth-client', () => ({ authClient: { signInWithPasskey } }))
vi.mock('@simplewebauthn/browser', () => ({}))

import { SignInForm } from './SignInForm'

const button = () =>
  screen.getByRole('button', { name: 'Sign in with a passkey' })

beforeEach(() => {
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {})
  router.replace.mockReset()
  signInWithPasskey.mockReset()
})

afterEach(() => vi.unstubAllGlobals())

describe('signing in with a passkey on the form', () => {
  it('goes on to where the person was going once the server says so', async () => {
    signInWithPasskey.mockResolvedValue({ ok: true })
    render(<SignInForm next="/app/orders" recoveryHoldHours={24} />)
    await userEvent.click(button())
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/app/orders')
  })

  it('stays on the form with the reason, and the password still works', async () => {
    signInWithPasskey.mockResolvedValue({
      ok: false,
      message: 'The passkey prompt was closed.',
    })
    render(<SignInForm next="/app" recoveryHoldHours={24} />)
    await userEvent.click(button())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The passkey prompt was closed.'
    )
    expect(router.replace).not.toHaveBeenCalled()
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.org')
    await userEvent.type(screen.getByLabelText('Password'), 'something')
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
  })

  it('is not offered in a browser without passkeys', () => {
    vi.stubGlobal('PublicKeyCredential', undefined)
    render(<SignInForm next="/app" recoveryHoldHours={24} />)
    expect(
      screen.queryByRole('button', { name: 'Sign in with a passkey' })
    ).toBeNull()
  })
})
