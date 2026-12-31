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
vi.mock('next/navigation', () => ({ usePathname: () => '/app/withdraw' }))

import { ApiError } from '~lib/api/errors'
import {
  getStepUpUi,
  type StepUpChallenge,
  type StepUpOutcome,
} from '~lib/auth/step-up-ui'

import { StepUpProvider } from './StepUpProvider'

const challengeId = '00000000-0000-4000-8000-000000000001'
const options = { challenge: 'AAAA', rpId: 'localhost', allowCredentials: [] }
const response = { id: 'AAAA', rawId: 'AAAA', type: 'public-key' }

/** What a withdrawal form asks a code for. */
const request = { body: { amount: '5.00', destinationId: 'dst_1' } }
const payment: StepUpChallenge = {
  scope: 'withdrawal:create',
  request,
  approval: {
    title: 'Send 5.00 ACUSD',
    facts: [{ label: 'To', value: 'My wallet, 0x600d...0001' }],
  },
}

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
function open(challenge: StepUpChallenge = payment) {
  const { unmount } = render(
    <QueryClientProvider client={new QueryClient()}>
      <StepUpProvider>
        <p>The page</p>
      </StepUpProvider>
    </QueryClientProvider>
  )
  const settled: { outcome?: StepUpOutcome; leave: () => void } = {
    leave: unmount,
  }
  act(() => {
    void getStepUpUi()
      .prompt(challenge)
      .then((outcome) => {
        settled.outcome = outcome
      })
  })
  return settled
}

const passkeyButton = () =>
  screen.findByRole('button', { name: 'Use a passkey' })

describe('what the step-up dialog asks for', () => {
  it('leads to sign in when the session has ended', async () => {
    post.mockRejectedValue(
      new ApiError(401, {
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        code: 'UNAUTHENTICATED',
        detail: 'Sign in to continue.',
      })
    )
    open()
    await userEvent.type(
      await screen.findByLabelText('Authenticator code'),
      '418207'
    )
    expect(
      await screen.findByRole('link', { name: 'Sign in to continue.' })
    ).toHaveAttribute('href', '/sign-in?next=%2Fapp%2Fwithdraw')
  })

  it('names the amount and who gets it, and asks for a code for that alone', async () => {
    const settled = open()
    const dialog = await screen.findByRole('dialog', {
      name: 'Send 5.00 ACUSD',
    })
    expect(dialog).toHaveAccessibleDescription(
      /^To\s*My wallet, 0x600d\.\.\.0001.* to approve this and nothing else\.$/
    )

    await userEvent.type(
      await screen.findByLabelText('Authenticator code'),
      '418207'
    )
    await waitFor(() => expect(settled.outcome?.status).toBe('verified'))
    expect(post).toHaveBeenCalledExactlyOnceWith('/api/v1/step-up/verify', {
      body: {
        scope: 'withdrawal:create',
        request,
        method: 'totp',
        code: '418207',
      },
    })
  })

  it('writes a whole address so that its characters can be compared, and a name as text', async () => {
    const address = `0x${'5e'.repeat(20)}`
    open({
      scope: 'destination:add',
      request: { body: { label: 'My wallet', address } },
      approval: {
        title: 'Add an address',
        facts: [
          { label: 'Name', value: 'My wallet' },
          { label: 'Address', value: address },
        ],
      },
    })
    expect(await screen.findByText(address)).toHaveClass('font-mono')
    expect(screen.getByText('My wallet')).not.toHaveClass('font-mono')
  })

  it('says what a code is for in general where it covers more than one thing', async () => {
    open({ scope: 'security:change' })
    expect(
      await screen.findByText(/ to change your security settings\.$/)
    ).toBeVisible()
    expect(screen.queryByText('To')).toBeNull()
  })

  it('is cancelled when the person leaves the page, so the next one opens', async () => {
    const left = open()
    await screen.findByRole('dialog')
    act(() => left.leave())
    await waitFor(() => expect(left.outcome).toEqual({ status: 'cancelled' }))

    // The same request again, on the page they came back to
    open()
    expect(
      await screen.findByRole('dialog', { name: 'Send 5.00 ACUSD' })
    ).toBeVisible()
  })

  it('keeps the words of the last one out of the next', async () => {
    open()
    await screen.findByRole('dialog', { name: 'Send 5.00 ACUSD' })
    act(() => {
      void getStepUpUi().prompt({ scope: 'security:change' })
    })
    await screen.findByText(/ to change your security settings\.$/)
    expect(screen.queryByText('Send 5.00 ACUSD')).toBeNull()
    expect(screen.queryByText('My wallet, 0x600d...0001')).toBeNull()
  })
})

describe('the step-up dialog of someone with a passkey', () => {
  it('asks for a challenge for the request, and sends the answer with it', async () => {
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
        { body: { scope: 'withdrawal:create', request } },
      ],
      [
        '/api/v1/step-up/verify',
        {
          body: {
            scope: 'withdrawal:create',
            request,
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
      body: {
        scope: 'withdrawal:create',
        request,
        method: 'totp',
        code: '418207',
      },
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
      screen.getByText('Use a passkey to approve this and nothing else.')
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
