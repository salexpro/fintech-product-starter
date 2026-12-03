import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion, StepUpDialog } from '@acme/ui'
import { ApiError } from '~lib/api/errors'

const read = vi.hoisted(() => vi.fn())
vi.mock('~lib/api/client', () => ({
  $api: {
    queryOptions: () => ({
      queryKey: ['get', '/api/demo/authenticator'],
      queryFn: () => read(),
    }),
  },
}))

import {
  DemoAuthenticatorPanel,
  groupCode,
  secondsLeftOf,
} from './DemoAuthenticatorPanel'

const notFound = new ApiError(404, {
  type: 'about:blank',
  title: 'Not Found',
  status: 404,
  code: 'NOT_FOUND',
})

function renderWith(children: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LiveRegion>{children}</LiveRegion>
    </QueryClientProvider>
  )
}

const writeText = vi.fn()

/**
 * userEvent puts a clipboard of its own on the navigator when it is set
 * up, so the stand-in for the browser's goes on after it.
 */
function setup() {
  const user = userEvent.setup()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return user
}

beforeEach(() => {
  read.mockReset()
  read.mockResolvedValue({ code: '482913', secondsLeft: 17, period: 30 })
  writeText.mockReset()
  writeText.mockResolvedValue(undefined)
})

describe('DemoAuthenticatorPanel', () => {
  it('shows the code of the moment, how long it lasts, and what a real product would do', async () => {
    renderWith(<DemoAuthenticatorPanel />)
    const panel = screen.getByRole('complementary', {
      name: 'Demo authenticator',
    })
    expect(await screen.findByText('482 913')).toBeVisible()
    expect(screen.getByText('17 s left')).toBeVisible()
    expect(panel).toHaveTextContent(
      'A real product would ask your own authenticator app.'
    )
  })

  it('sits in the flow at the bottom, so it covers none of the page', () => {
    renderWith(<DemoAuthenticatorPanel />)
    const panel = screen.getByRole('complementary', {
      name: 'Demo authenticator',
    })
    expect(panel.className).toMatch(/\bsticky\b/)
    expect(panel.className).toMatch(/\bbottom-0\b/)
    expect(panel.className).not.toMatch(/\b(fixed|absolute)\b/)
    // Under the page's popovers and dialogs, and above the dimmed page
    // only while a dialog asks for a code
    expect(panel.className).toMatch(/\bz-40\b/)
    expect(panel.className).toMatch(/\bcode-prompt:z-60\b/)
  })

  it('copies the code without its space, and says so', async () => {
    const user = setup()
    renderWith(<DemoAuthenticatorPanel />)
    await screen.findByText('482 913')
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('482913')
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent('Code copied.')
  })

  it('says so when copying does not work', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    const user = setup()
    renderWith(<DemoAuthenticatorPanel />)
    await screen.findByText('482 913')
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(screen.getByRole('status')).toHaveTextContent(
      'Copying did not work. Type the code instead.'
    )
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible()
  })

  it('renders nothing for someone without a demo authenticator', async () => {
    read.mockRejectedValue(notFound)
    const { container } = renderWith(<DemoAuthenticatorPanel />)
    await waitFor(() => expect(read).toHaveBeenCalled())
    await waitFor(() =>
      expect(
        screen.queryByRole('complementary', { name: 'Demo authenticator' })
      ).toBeNull()
    )
    expect(container.querySelector('aside')).toBeNull()
    // Asked once: the answer would not change
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('lets the step-up dialog take the code it shows, typed on the keyboard', async () => {
    const user = setup()
    const onVerify = vi.fn().mockResolvedValue(undefined)
    renderWith(
      <>
        <p>The page</p>
        <DemoAuthenticatorPanel />
        <StepUpDialog open onOpenChange={() => {}} onVerify={onVerify} />
      </>
    )
    const shown = (await screen.findByText(/^\d{3} \d{3}$/)).textContent!
    // The dialog has the keyboard, in its code field
    const field = screen.getByLabelText('Authenticator code')
    await waitFor(() => expect(field).toHaveFocus())
    await user.keyboard(shown.replace(' ', ''))
    await waitFor(() => expect(onVerify).toHaveBeenCalledWith('482913'))
  })

  it('lets a code copied before the dialog opens be pasted into it', async () => {
    const user = setup()
    const onVerify = vi.fn().mockResolvedValue(undefined)
    function Page() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Send
          </button>
          <DemoAuthenticatorPanel />
          <StepUpDialog
            open={open}
            onOpenChange={setOpen}
            onVerify={onVerify}
          />
        </>
      )
    }
    renderWith(<Page />)
    await screen.findByText('482 913')

    // By keyboard: to the copy button, then to the action
    await user.tab()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(writeText).toHaveBeenCalledWith('482913')
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'Send' })).toHaveFocus()
    await user.keyboard('{Enter}')

    const field = await screen.findByLabelText('Authenticator code')
    await waitFor(() => expect(field).toHaveFocus())
    await user.paste('482913')
    await waitFor(() => expect(onVerify).toHaveBeenCalledWith('482913'))
  })
})

describe('the parts of the panel', () => {
  it('groups a code in threes', () => {
    expect(groupCode('012345')).toBe('012 345')
  })

  it('counts the seconds down from the moment of the reading, never below zero', () => {
    const at = 1_000_000
    expect(secondsLeftOf({ secondsLeft: 17 }, at, at)).toBe(17)
    expect(secondsLeftOf({ secondsLeft: 17 }, at, at + 400)).toBe(17)
    expect(secondsLeftOf({ secondsLeft: 17 }, at, at + 1_000)).toBe(16)
    expect(secondsLeftOf({ secondsLeft: 17 }, at, at + 16_500)).toBe(1)
    expect(secondsLeftOf({ secondsLeft: 17 }, at, at + 17_000)).toBe(0)
    expect(secondsLeftOf({ secondsLeft: 17 }, at, at + 90_000)).toBe(0)
    // A clock read before the reading arrived adds nothing
    expect(secondsLeftOf({ secondsLeft: 17 }, at, at - 3_000)).toBe(17)
  })
})
