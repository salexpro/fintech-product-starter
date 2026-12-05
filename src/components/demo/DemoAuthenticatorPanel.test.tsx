import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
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

import { DemoAuthenticatorPanel } from './DemoAuthenticatorPanel'
import { groupCode, secondsLeftOf } from './use-demo-authenticator'

const problem = (status: number, code: string, retryAfterSeconds?: number) =>
  new ApiError(status, {
    type: 'about:blank',
    title: '',
    status,
    code,
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
  })

function renderWith(children: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LiveRegion>{children}</LiveRegion>
    </QueryClientProvider>
  )
}

const panel = () =>
  screen.queryByRole('complementary', { name: 'Demo authenticator' })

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
    expect(await screen.findByText('482 913')).toBeVisible()
    expect(screen.getByText('17 s left')).toBeVisible()
    expect(panel()).toHaveTextContent(
      'A real product would ask your own authenticator app.'
    )
  })

  it('sits in the flow at the bottom, under the page menus and dialogs', () => {
    renderWith(<DemoAuthenticatorPanel />)
    const className = panel()!.className
    expect(className).toMatch(/\bsticky\b/)
    expect(className).toMatch(/\bbottom-0\b/)
    expect(className).toMatch(/\bz-40\b/)
    expect(className).not.toMatch(/\b(fixed|absolute)\b/)
    // Never raised above a dialog: the dialog shows the code itself
    expect(className).not.toMatch(/z-(50|60)|code-prompt/)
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
  })

  it.each([
    [404, 'NOT_FOUND', 'someone without a demo authenticator'],
    [401, 'UNAUTHENTICATED', 'someone whose session ended'],
  ])(
    'renders nothing on a %i, for %s, and stops asking',
    async (status, code) => {
      read.mockRejectedValue(problem(status, code))
      renderWith(<DemoAuthenticatorPanel />)
      await waitFor(() => expect(read).toHaveBeenCalled())
      await waitFor(() => expect(panel()).toBeNull())
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(read).toHaveBeenCalledTimes(1)
    }
  )

  it('says so on a 429, and asks again after the wait', async () => {
    read.mockRejectedValueOnce(problem(429, 'RATE_LIMITED', 1))
    renderWith(<DemoAuthenticatorPanel />)
    expect(
      await screen.findByText(
        /^Too many requests for the code\. Trying again in \d s\.$/
      )
    ).toBeVisible()
    expect(panel()).not.toBeNull()
    expect(
      await screen.findByText('482 913', {}, { timeout: 3000 })
    ).toBeVisible()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('says so on any other failure, and keeps asking', async () => {
    read.mockRejectedValueOnce(problem(403, 'FORBIDDEN'))
    renderWith(<DemoAuthenticatorPanel />)
    expect(
      await screen.findByText('The code could not be loaded. Trying again.')
    ).toBeVisible()
    expect(panel()).not.toBeNull()
  })
})

describe('the parts of the demo authenticator', () => {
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
