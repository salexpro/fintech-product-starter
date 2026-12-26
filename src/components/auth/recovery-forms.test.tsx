import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '~lib/api/errors'

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
const post = vi.hoisted(() => vi.fn())
vi.mock('~lib/api/client', () => ({ api: { POST: post } }))
const signIn = vi.hoisted(() => vi.fn())
vi.mock('~lib/auth/auth-client', () => ({ authClient: { signIn } }))
vi.mock('@simplewebauthn/browser', () => ({}))

import { ForgotPasswordForm } from './ForgotPasswordForm'
import { NewPasswordForm } from './NewPasswordForm'
import { SignInForm } from './SignInForm'

const refusal = (status: number, code: string, detail: string) =>
  new ApiError(status, {
    type: 'about:blank',
    title: 'No',
    status,
    code: code as never,
    detail,
  })
const back = (needsAuthenticator: boolean) => ({
  data: {
    nothingLeavesUntil: '2026-12-25T10:00:00.000Z',
    needsAuthenticator,
    backupCodesLeft: 9,
  },
})
const show = (form: ReactNode) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {form}
    </QueryClientProvider>
  )

beforeEach(() => {
  router.replace.mockReset()
  post.mockReset()
  signIn.mockReset()
})
afterEach(() => {
  window.location.hash = ''
  sessionStorage.clear()
})

describe('signing in without the phone', () => {
  /** As far as the field for a backup code. */
  async function toBackupCode() {
    const user = userEvent.setup()
    signIn.mockResolvedValue({ status: 'second_factor' })
    show(<SignInForm next="/app/orders" recoveryHoldHours={24} />)
    await user.type(screen.getByLabelText('Email'), 'a@example.org')
    await user.type(screen.getByLabelText('Password'), 'something')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await user.click(
      await screen.findByRole('button', { name: 'Use a backup code' })
    )
    return user
  }

  it('says what a code costs before one is used, and leads on to another app', async () => {
    const user = await toBackupCode()
    const field = screen.getByLabelText('Backup code')
    expect(field).toHaveFocus()
    expect(screen.getByRole('link', { name: 'Contact support' })).toBeVisible()
    expect(
      screen.getByText(/^For 24 hours after this nothing can leave/)
    ).toBeVisible()
    post.mockResolvedValue(back(true))
    await user.type(field, 'abcde-12345')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(post).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/recovery/backup-code',
      { body: { code: 'abcde-12345' } }
    )
    expect(
      await screen.findByRole('button', { name: 'Set up the new app' })
    ).toBeVisible()
    expect(router.replace).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/app/orders')
  })

  it('sends nothing that is no code, and says why one was refused', async () => {
    const user = await toBackupCode()
    await user.type(screen.getByLabelText('Backup code'), '123456{enter}')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'ten letters and digits'
    )
    expect(post).not.toHaveBeenCalled()

    post.mockRejectedValue(
      refusal(422, 'RECOVERY_CODE_WRONG', 'That backup code does not work.')
    )
    await user.clear(screen.getByLabelText('Backup code'))
    await user.type(screen.getByLabelText('Backup code'), 'ABCDE12345{enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That backup code does not work.'
    )
  })

  it('goes back to the password when that was too long ago', async () => {
    const user = await toBackupCode()
    post.mockRejectedValue(
      refusal(401, 'SIGN_IN_AGAIN', 'That took too long. Sign in again.')
    )
    await user.type(screen.getByLabelText('Backup code'), 'ABCDE-12345{enter}')
    expect(await screen.findByLabelText('Password')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('That took too long.')
  })
})

describe('asking for a link', () => {
  it('says the same for every address', async () => {
    const user = userEvent.setup()
    post.mockResolvedValue({ data: {} })
    show(<ForgotPasswordForm />)
    await user.click(screen.getByRole('button', { name: 'Send me a link' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the email')
    expect(post).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('Email'), 'a@example.org{enter}')
    const answer = await screen.findByText(/If there is an account for/)
    expect(answer).toHaveTextContent(
      'If there is an account for a@example.org, a link is on its way to it. It works once, for 20 minutes.'
    )
    expect(answer).toHaveFocus()
    // Also to whoever had three of them and gets no fourth
    expect(screen.getByText(/^Nothing there\?/)).toHaveTextContent(
      'After three links it can take up to an hour until we send another.'
    )
    expect(post).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/recovery/password-link',
      { body: { email: 'a@example.org' } }
    )
  })
})

describe('the page a link leads to', () => {
  const open = (needsCode: boolean) => {
    window.location.hash = '#the-token'
    post.mockResolvedValueOnce({ data: { needsCode } })
    show(<NewPasswordForm holdHours={24} />)
  }
  const press = () =>
    userEvent.click(screen.getByRole('button', { name: 'Set new password' }))

  it('asks for a code where there is a second factor, and signs in', async () => {
    open(true)
    const password = await screen.findByLabelText('New password')
    expect(post).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/recovery/password-link/read',
      { body: { token: 'the-token' } }
    )
    await userEvent.type(password, 'short')
    await press()
    expect(screen.getByRole('alert')).toHaveTextContent('at least 12')
    await userEvent.type(password, ' no longer short')
    await press()
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the 6 digits')

    post.mockResolvedValueOnce(back(false))
    await userEvent.type(screen.getByLabelText('Authenticator code'), '123456')
    await press()
    expect(post).toHaveBeenLastCalledWith('/api/v1/recovery/password', {
      body: {
        token: 'the-token',
        password: 'short no longer short',
        proof: { method: 'totp', code: '123456' },
      },
    })
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/app'))
    expect(
      screen.getByRole('heading', { name: 'Your password is changed' })
    ).toBeVisible()
  })

  /** The page once more, in the same tab, with the same address. */
  function reload() {
    cleanup()
    post.mockReset()
    post.mockRejectedValue(
      refusal(410, 'PASSWORD_LINK_NOT_GOOD', 'This link does not work.')
    )
    show(<NewPasswordForm holdHours={24} />)
  }

  it('says after a reload that the password is changed, and not that the link is dead', async () => {
    open(false)
    post.mockResolvedValueOnce(back(false))
    await userEvent.type(
      await screen.findByLabelText('New password'),
      'a long password'
    )
    await press()
    await screen.findByRole('heading', { name: 'Your password is changed' })

    reload()
    expect(
      screen.getByRole('heading', { name: 'Your password is changed' })
    ).toBeVisible()
    expect(
      screen.getByRole('link', { name: 'Go to your account' })
    ).toHaveAttribute('href', '/app')
    expect(post).not.toHaveBeenCalled()

    // Another link in the same tab is another matter
    window.location.hash = '#another-token'
    reload()
    expect(await screen.findByRole('alert')).toHaveTextContent('does not work')
  })

  it('takes a backup code instead, and leads on to another app', async () => {
    open(true)
    await userEvent.type(
      await screen.findByLabelText('New password'),
      'a long password'
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Use a backup code' })
    )
    post.mockRejectedValueOnce(
      refusal(422, 'RECOVERY_CODE_WRONG', 'That backup code does not work.')
    )
    await userEvent.type(screen.getByLabelText('Backup code'), 'ABCDE-12345')
    await press()
    expect(await screen.findByRole('alert')).toHaveTextContent('does not work')
    // The password stays, the used code does not
    expect(screen.getByLabelText('New password')).toHaveValue('a long password')
    expect(screen.getByLabelText('Backup code')).toHaveValue('')

    post.mockResolvedValueOnce(back(true))
    await userEvent.type(screen.getByLabelText('Backup code'), 'ABCDE-22222')
    await press()
    expect(
      await screen.findByRole('button', { name: 'Set up the new app' })
    ).toBeVisible()
    expect(router.replace).not.toHaveBeenCalled()

    // The same after a reload: what is changed, and what is left to do
    const changed = /^Your password is changed, and you are signed in\./
    expect(screen.getByText(changed)).toBeVisible()
    reload()
    expect(screen.getByText(changed)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/app')
    reload()
    expect(
      screen.getByRole('heading', { name: 'Your password is changed' })
    ).toBeVisible()
  })

  it('keeps the codes of a new app until they are saved, and says after a reload that it is on', async () => {
    // The tab was loaded again before the app was set up, too
    window.location.hash = '#the-token'
    sessionStorage.setItem('acme:password-changed-with', 'needs_app:the-token')
    const { rerender } = show(<NewPasswordForm holdHours={24} />)
    post.mockResolvedValueOnce({
      data: { uri: 'otpauth://totp/Acme?secret=ABCD', manualKey: 'ABCD' },
    })
    await userEvent.click(
      screen.getByRole('button', { name: 'Set up the new app' })
    )
    post.mockResolvedValueOnce({ data: { backupCodes: ['ABCDE-12345'] } })
    await userEvent.type(
      await screen.findByLabelText('Authenticator code'),
      '123456'
    )
    const codes = await screen.findByRole('list', { name: 'Backup codes' })
    expect(
      screen.getByRole('heading', { name: 'Your new app is on' })
    ).toBeVisible()
    // What the tab remembers has changed, and the page is drawn once more
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <NewPasswordForm holdHours={24} />
      </QueryClientProvider>
    )
    expect(codes).toBeVisible()

    reload()
    expect(screen.queryByText(/the old one stops working/)).toBeNull()
    expect(screen.getByText(/^Your new app is on\./)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Security page' })).toHaveAttribute(
      'href',
      '/app/settings/security'
    )
  })

  it('asks for the password alone where there is none', async () => {
    open(false)
    await screen.findByLabelText('New password')
    expect(screen.queryByLabelText('Authenticator code')).toBeNull()
  })

  it('offers a new link when this one is of no use', async () => {
    post.mockRejectedValue(
      refusal(410, 'PASSWORD_LINK_NOT_GOOD', 'This link does not work.')
    )
    window.location.hash = '#old'
    const { unmount } = show(<NewPasswordForm holdHours={24} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('does not work')
    expect(
      screen.getByRole('link', { name: 'Ask for a new link' })
    ).toHaveAttribute('href', '/forgot-password')
    unmount()
    // Opened with no token at all
    post.mockClear()
    window.location.hash = ''
    show(<NewPasswordForm holdHours={24} />)
    expect(screen.getByRole('alert')).toBeVisible()
    expect(post).not.toHaveBeenCalled()
  })
})
