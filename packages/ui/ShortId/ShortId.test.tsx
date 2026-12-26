import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '../LiveRegion'
import { shortenId, ShortId } from './ShortId'

const HASH =
  '0x24e626906b23153c9254734de258d5782ea5d5ca7e8d50c150f9b3027d0d0f7d'

describe('shortenId', () => {
  it.each([
    [HASH, '0x24e6…0f7d'],
    ['adf412e3-c1e0-598b-89d4-9f94a7ae2c68', 'adf412…2c68'],
    ['mock_rails_deposit:adf412e3-c1e0-598b-89d4-9f94a7ae2c68', 'adf412…2c68'],
    // Leaving out one letter to write a mark in its place helps nobody
    ['12345678901', '12345678901'],
    ['123456789012', '123456…9012'],
    ['payout:42', '42'],
    ['', ''],
  ])('writes %s as %s', (id, short) => {
    expect(shortenId(id)).toBe(short)
  })
})

describe('ShortId', () => {
  const writeText = vi.fn()

  /** userEvent has a clipboard of its own: the stand-in goes on after it. */
  function setup(user = userEvent.setup()) {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    render(
      <LiveRegion>
        <ShortId value={HASH} label="reference" />
      </LiveRegion>
    )
    return user
  }

  beforeEach(() => {
    writeText.mockReset()
    writeText.mockResolvedValue(undefined)
  })
  afterEach(() => vi.useRealTimers())

  it('shows both ends, and has the whole of it in the title', () => {
    setup()
    expect(screen.getByText('0x24e6…0f7d')).toHaveAttribute('title', HASH)
  })

  it('copies the whole id, and says so to everyone', async () => {
    const user = setup()
    const button = screen.getByRole('button', {
      name: 'Copy the reference 0x24e6…0f7d',
    })
    expect(button).toHaveAttribute('title', 'Copy')
    await user.click(button)
    expect(writeText).toHaveBeenCalledWith(HASH)
    expect(button).toHaveAttribute('title', 'Copied')
    expect(screen.getByRole('status')).toHaveTextContent(
      'The reference was copied.'
    )
  })

  it('goes back to the copy icon after a moment', async () => {
    // It goes on by itself: the test library waits on a timer after a click
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = setup(
      userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
    )
    const button = screen.getByRole('button')
    await user.click(button)
    expect(button).toHaveAttribute('title', 'Copied')
    act(() => vi.advanceTimersByTime(2000))
    expect(button).toHaveAttribute('title', 'Copy')
  })

  it('never says it was copied when it was not', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    const user = setup()
    await user.click(screen.getByRole('button'))
    expect(screen.getByRole('button')).toHaveAttribute('title', 'Copy')
    expect(screen.getByRole('status')).toHaveTextContent(
      'The reference was not copied.'
    )
  })
})
