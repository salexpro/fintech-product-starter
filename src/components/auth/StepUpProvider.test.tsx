import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const methods = vi.hoisted(() => vi.fn())
const post = vi.hoisted(() => vi.fn())
vi.mock('~lib/api/client', () => ({
  $api: {
    queryOptions: (_method: string, path: string) => ({
      queryKey: ['get', path],
      queryFn: () => methods(),
    }),
  },
  api: { POST: post },
}))
const ask = vi.hoisted(() => vi.fn())
vi.mock('@simplewebauthn/browser', () => ({ startAuthentication: ask }))

import { getStepUpUi, type StepUpOutcome } from '~lib/auth/step-up-ui'

import { StepUpProvider } from './StepUpProvider'

const challengeId = '00000000-0000-4000-8000-000000000001'
const options = { challenge: 'AAAA', rpId: 'localhost', allowCredentials: [] }
const response = { id: 'AAAA', rawId: 'AAAA', type: 'public-key' }

const granted = {
  scope: 'withdrawal:create',
  method: 'passkey',
  expiresAt: '2026-01-01T12:05:00.000Z',
  singleUse: true,
}

beforeEach(() => {
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {})
  methods.mockReset().mockResolvedValue({ methods: ['passkey', 'totp'] })
  ask.mockReset().mockResolvedValue(response)
  post.mockReset().mockImplementation(async (path: string) => ({
    data: path.endsWith('/options') ? { challengeId, options } : granted,
  }))
})

afterEach(() => vi.unstubAllGlobals())

/** Opens the prompt, and returns what it settled with, once it has. */
function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StepUpProvider>
        <p>The page</p>
      </StepUpProvider>
    </QueryClientProvider>
  )
  const settled: { outcome?: StepUpOutcome } = {}
  act(() => {
    void getStepUpUi()
      .prompt({ scope: 'withdrawal:create' })
      .then((outcome) => {
        settled.outcome = outcome
      })
  })
  return settled
}

const passkeyButton = () =>
  screen.findByRole('button', { name: 'Use a passkey' })

describe('the step-up dialog of someone with a passkey', () => {
  it('asks for a challenge for the scope, and sends the answer with it', async () => {
    const settled = open()
    await userEvent.click(await passkeyButton())

    await waitFor(() =>
      expect(settled.outcome).toEqual({
        status: 'verified',
        grant: {
          scope: 'withdrawal:create',
          expiresAt: new Date(granted.expiresAt),
          singleUse: true,
        },
      })
    )
    expect(post.mock.calls).toEqual([
      [
        '/api/v1/step-up/passkey/options',
        { body: { scope: 'withdrawal:create' } },
      ],
      [
        '/api/v1/step-up/verify',
        {
          body: {
            scope: 'withdrawal:create',
            method: 'passkey',
            challengeId,
            response,
          },
        },
      ],
    ])
  })

  it('falls back to the code when the passkey prompt is closed', async () => {
    ask.mockRejectedValue(
      Object.assign(new Error('raw text of the browser'), {
        code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
      })
    )
    const settled = open()
    await userEvent.click(await passkeyButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The passkey prompt was closed.'
    )
    expect(settled.outcome).toBeUndefined()
    const code = screen.getByLabelText('Authenticator code')
    await waitFor(() => expect(code).toHaveFocus())

    await userEvent.type(code, '418207')
    await waitFor(() => expect(settled.outcome?.status).toBe('verified'))
    expect(post).toHaveBeenLastCalledWith('/api/v1/step-up/verify', {
      body: { scope: 'withdrawal:create', method: 'totp', code: '418207' },
    })
  })

  it('shows only the code in a browser without passkeys, and to someone who has none', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined)
    open()
    await screen.findByLabelText('Authenticator code')
    expect(screen.queryByRole('button', { name: 'Use a passkey' })).toBeNull()
    expect(
      screen.getByText(/^Enter the 6-digit code from your authenticator app/)
    ).toBeVisible()
  })

  it('offers no code to someone who has only a passkey', async () => {
    methods.mockResolvedValue({ methods: ['passkey'] })
    open()
    await passkeyButton()
    expect(screen.queryByLabelText('Authenticator code')).toBeNull()
    expect(
      screen.getByText('Use a passkey to send a withdrawal.')
    ).toBeVisible()
  })

  it('says to set up an authenticator when there is no way to verify', async () => {
    methods.mockResolvedValue({ methods: [] })
    open()
    expect(
      await screen.findByText(/You need an authenticator app for this/)
    ).toBeVisible()
  })
})
