import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '~lib/api/errors'
import { stepUpStore } from '~lib/auth/step-up-store'

const post = vi.hoisted(() => vi.fn())
const refresh = vi.hoisted(() => vi.fn())
vi.mock('~lib/api/client', () => ({ api: { POST: post } }))
vi.mock('~lib/auth/auth-client', () => ({ authClient: {} }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

import { AuthenticatorSetupFlow, startOtherApp } from './AuthenticatorSetup'

const CONFIRM = '/api/v1/me/authenticator/confirm'
const CODES = Array.from({ length: 10 }, (_, index) => `AAAA${index}-BBBBB`)
const refusal = (status: number, code: string, detail = 'No.') =>
  new ApiError(status, {
    type: 'about:blank',
    title: 'No',
    status,
    code: code as never,
    detail,
    ...(code === 'STEP_UP_REQUIRED' && { scope: 'backup_codes:renew' }),
  })

/** A server whose app is on, though the first answer never came. */
function withLostAnswer() {
  let hasGrant = false
  post.mockImplementation(async (path: string, options?: { body?: object }) => {
    const { code } = (options?.body ?? {}) as { code?: string }
    switch (path) {
      case '/api/v1/me/authenticator/other':
        return {
          data: {
            uri: 'otpauth://totp/Acme:a%40example.org?secret=JBSWY3DPEHPK3PXP',
            manualKey: 'JBSWY3DPEHPK3PXP',
          },
        }
      case CONFIRM:
        if (post.mock.calls.filter(([at]) => at === CONFIRM).length === 1) {
          throw new TypeError('Failed to fetch')
        }
        throw refusal(409, 'AUTHENTICATOR_ALREADY_ON')
      case '/api/v1/step-up/verify':
        if (code === '000000') {
          throw refusal(422, 'STEP_UP_INVALID', 'That code is not right.')
        }
        hasGrant = true
        return {
          data: { expiresAt: '2026-12-25T10:05:00.000Z', singleUse: true },
        }
      case '/api/v1/me/backup-codes':
        if (!hasGrant) throw refusal(403, 'STEP_UP_REQUIRED')
        return { data: { backupCodes: CODES } }
      default:
        throw new Error(path)
    }
  })
}

async function lose() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthenticatorSetupFlow startWithoutPassword={startOtherApp} />
    </QueryClientProvider>
  )
  await userEvent.click(screen.getByRole('button'))
  await userEvent.type(
    await screen.findByLabelText('Authenticator code'),
    '111111'
  )
  // Nobody knows yet whether it is on
  expect(await screen.findByRole('alert')).toBeVisible()
  await userEvent.type(screen.getByLabelText('Authenticator code'), '222222')
  const heading = await screen.findByRole('heading', {
    name: 'Your app is on already',
  })
  await waitFor(() => expect(heading).toHaveFocus())
}

beforeEach(() => {
  post.mockReset()
  refresh.mockReset()
  stepUpStore.clear()
  withLostAnswer()
})

describe('an app that is on, though the answer to its first code got lost', () => {
  it('is said to be on, and gets new backup codes for a code of it', async () => {
    await lose()
    expect(screen.getByText(/^Keep it on your phone\./)).toBeVisible()
    expect(screen.queryByText(/start again/i)).toBeNull()

    const field = () => screen.getByLabelText('Authenticator code')
    await userEvent.type(field(), '000000')
    expect(await screen.findByRole('alert')).toHaveTextContent('not right')
    expect(field()).toHaveValue('')

    await userEvent.type(field(), '333333')
    const list = await screen.findByRole('list', { name: 'Backup codes' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(10)
    expect(post).toHaveBeenCalledWith('/api/v1/step-up/verify', {
      body: { scope: 'backup_codes:renew', method: 'totp', code: '333333' },
    })
    await userEvent.click(
      screen.getByRole('button', { name: 'I have saved them' })
    )
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('can do without for now, and the page then shows it as on', async () => {
    await lose()
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(refresh).toHaveBeenCalledOnce()
  })
})
