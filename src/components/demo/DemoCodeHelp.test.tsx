import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { StepUpDialog } from '@acme/ui'
import { ApiError } from '~lib/api/errors'

const read = vi.hoisted(() => vi.fn())
const methods = vi.hoisted(() => vi.fn())
const post = vi.hoisted(() => vi.fn())
vi.mock('~lib/api/client', () => ({
  $api: {
    queryOptions: (_method: string, path: string) => ({
      queryKey: ['get', path],
      queryFn: () => (path === '/api/demo/authenticator' ? read() : methods()),
    }),
  },
  api: { POST: post },
}))

import { StepUpProvider } from '~components/auth/StepUpProvider'
import { getStepUpUi } from '~lib/auth/step-up-ui'

import { DemoCodeHelp } from './DemoCodeHelp'

const client = () => new QueryClient()

/** The kit's dialog, with the demo's help under its field. */
function Dialog({ onVerify }: { onVerify: (code: string) => Promise<void> }) {
  const [open, setOpen] = useState(true)
  return (
    <QueryClientProvider client={client()}>
      <StepUpDialog
        open={open}
        onOpenChange={setOpen}
        onVerify={onVerify}
        codeHelp={(field) => <DemoCodeHelp fill={field.fill} />}
      />
    </QueryClientProvider>
  )
}

const field = () => screen.getByLabelText('Authenticator code')
const dialog = () => screen.getByRole('dialog', { name: 'Verify it is you' })

beforeEach(() => {
  read.mockReset()
  read.mockResolvedValue({
    code: '482913',
    secondsLeft: 17,
    period: 30,
    used: false,
  })
  methods.mockReset()
  methods.mockResolvedValue({ methods: ['totp'] })
  post.mockReset()
})

describe('DemoCodeHelp, inside the step-up dialog', () => {
  it('shows the code, its time left and what a real product would do, in the dialog', async () => {
    render(<Dialog onVerify={async () => undefined} />)
    const help = await within(dialog()).findByRole('region', {
      name: 'Demo authenticator',
    })
    expect(await within(help).findByText('482 913')).toBeVisible()
    expect(help).toHaveTextContent('17 s left')
    // The dialog covers everything else on the page, the tour's bar too, so
    // it says itself what to press
    expect(help).toHaveTextContent(
      'Press Use this code, then Verify. A real product would ask your own authenticator app.'
    )
  })

  it('does not offer a code this session has used, and says when the next one comes', async () => {
    read.mockResolvedValue({
      code: '482913',
      secondsLeft: 12,
      period: 30,
      used: true,
    })
    render(<Dialog onVerify={async () => undefined} />)
    expect(
      await screen.findByRole('button', { name: 'Use this code' })
    ).toBeDisabled()
    expect(
      screen.getByText(
        /You used this code already.*The next one comes in 12 s\./
      )
    ).toBeVisible()
  })

  it('puts the code in the field by mouse, says so inside the dialog, and leaves Verify to the person', async () => {
    const onVerify = vi.fn(async () => undefined)
    const user = userEvent.setup()
    render(<Dialog onVerify={onVerify} />)
    await user.click(
      await screen.findByRole('button', { name: 'Use this code' })
    )
    expect(field()).toHaveValue('482913')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Verify' })).toHaveFocus()
    )
    const said = within(dialog()).getByText(
      'Code 482 913 is in the field. Press Verify.'
    )
    expect(said).toHaveAttribute('aria-live', 'polite')
    expect(onVerify).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Verify' }))
    expect(onVerify).toHaveBeenCalledExactlyOnceWith('482913')
  })

  it('works by keyboard alone, from the code field', async () => {
    const onVerify = vi.fn(async () => undefined)
    const user = userEvent.setup()
    render(<Dialog onVerify={onVerify} />)
    await screen.findByRole('button', { name: 'Use this code' })
    await waitFor(() => expect(field()).toHaveFocus())
    await user.tab()
    expect(screen.getByRole('button', { name: 'Use this code' })).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Verify' })).toHaveFocus()
    )
    await user.keyboard('{Enter}')
    expect(onVerify).toHaveBeenCalledExactlyOnceWith('482913')
  })

  it('says so on a 429, with no code to use until the wait is over', async () => {
    read.mockRejectedValue(
      new ApiError(429, {
        type: 'about:blank',
        title: '',
        status: 429,
        code: 'RATE_LIMITED',
        retryAfterSeconds: 20,
      })
    )
    render(<Dialog onVerify={async () => undefined} />)
    expect(
      await within(dialog()).findByText(
        /^Too many requests for the code\. Trying again in \d+ s\.$/
      )
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Use this code' })).toBeNull()
  })

  it('is not there for someone without a demo authenticator', async () => {
    read.mockRejectedValue(
      new ApiError(404, {
        type: 'about:blank',
        title: '',
        status: 404,
        code: 'NOT_FOUND',
      })
    )
    render(<Dialog onVerify={async () => undefined} />)
    await waitFor(() => expect(read).toHaveBeenCalled())
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Demo authenticator' })
      ).toBeNull()
    )
  })
})

describe('StepUpProvider', () => {
  const open = () =>
    act(() => {
      void getStepUpUi().prompt({ scope: 'withdrawal:create' })
    })

  it('shows the demo authenticator in its dialog when the layout says so', async () => {
    render(
      <QueryClientProvider client={client()}>
        <StepUpProvider demoCodes>
          <p>The page</p>
        </StepUpProvider>
      </QueryClientProvider>
    )
    await open()
    expect(
      await within(dialog()).findByRole('button', { name: 'Use this code' })
    ).toBeVisible()
  })

  it('shows nothing of the demo, and asks for nothing, otherwise', async () => {
    render(
      <QueryClientProvider client={client()}>
        <StepUpProvider>
          <p>The page</p>
        </StepUpProvider>
      </QueryClientProvider>
    )
    await open()
    await within(dialog()).findByLabelText('Authenticator code')
    expect(
      within(dialog()).queryByRole('region', { name: 'Demo authenticator' })
    ).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })
})
