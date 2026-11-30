import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { STALE_CLAIM_MS } from '~domain/outbox/events'

import { withDeadline } from './deadline'
import { classifyProviderError, ProviderError } from './errors'
import { SCREENING_PROVIDER_DEADLINE_MS } from './screening/port'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** A call that answers only when the test says so. */
function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe('withDeadline', () => {
  it('answers what the call answers in time, and leaves no timer behind', async () => {
    const call = vi.fn(async () => 'clear')

    await expect(withDeadline('screening', 1_000, call)).resolves.toBe('clear')

    expect(call).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('passes on a failure that comes in time', async () => {
    const down = new Error('connect ECONNREFUSED')
    await expect(
      withDeadline('screening', 1_000, async () => {
        throw down
      })
    ).rejects.toBe(down)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up on a call that hangs, with a timeout worth another try', async () => {
    const answer = pending<string>()
    let seen: AbortSignal | undefined
    const attempt = withDeadline('screening', 1_000, (signal) => {
      seen = signal
      return answer.promise
    })
    const caught = attempt.catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(999)
    expect(seen?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    const error = await caught
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      code: 'PROVIDER_TIMEOUT',
      retryable: true,
      provider: 'screening',
    })
    expect(classifyProviderError(error)).toMatchObject({
      code: 'PROVIDER_TIMEOUT',
      retryable: true,
    })
    // The adapter is told to stop, with the same error as the reason
    expect(seen?.aborted).toBe(true)
    expect(seen?.reason).toBe(error)

    // An answer that comes too late changes nothing and is not lost as
    // an unhandled rejection
    answer.reject(new Error('too late'))
    await vi.runAllTimersAsync()
  })
})

describe('SCREENING_PROVIDER_DEADLINE_MS', () => {
  it('is a few seconds, in whole milliseconds', () => {
    expect(Number.isSafeInteger(SCREENING_PROVIDER_DEADLINE_MS)).toBe(true)
    expect(SCREENING_PROVIDER_DEADLINE_MS).toBeGreaterThanOrEqual(1_000)
    expect(SCREENING_PROVIDER_DEADLINE_MS).toBeLessThanOrEqual(10_000)
  })

  it('ends well before the outbox takes back the claim of the handler that waits', () => {
    expect(SCREENING_PROVIDER_DEADLINE_MS * 10).toBeLessThanOrEqual(
      STALE_CLAIM_MS
    )
  })
})
