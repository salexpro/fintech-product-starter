import { act, render, renderHook, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useSubmitGuard } from './submit-guard'

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

/** A money form's button, guarded the way the lanes guard it. */
function Form({ send }: { send: () => Promise<string> }) {
  const { guard, inFlight } = useSubmitGuard()
  return (
    <button
      type="button"
      // Reads the last render, as the forms did. Two clicks in one frame
      // both see it enabled; the guard is what stops the second.
      disabled={inFlight}
      onClick={() => void guard(send)}
    >
      Place order
    </button>
  )
}

describe('useSubmitGuard', () => {
  it('sends once for two clicks in one tick', async () => {
    const answer = deferred<string>()
    const send = vi.fn(() => answer.promise)
    render(<Form send={send} />)
    const button = screen.getByRole('button', { name: 'Place order' })

    // Two clicks before React renders again
    button.click()
    button.click()
    expect(send).toHaveBeenCalledTimes(1)

    await act(async () => answer.resolve('ord_1'))
    expect(button).toBeEnabled()
  })

  it('answers undefined to a call it did not send', async () => {
    const answer = deferred<string>()
    const { result } = renderHook(() => useSubmitGuard())

    let first!: Promise<string | undefined>
    let second!: Promise<string | undefined>
    act(() => {
      first = result.current.guard(() => answer.promise)
      second = result.current.guard(async () => 'sent twice')
    })
    expect(result.current.inFlight).toBe(true)
    await act(async () => answer.resolve('ord_1'))

    expect(await first).toBe('ord_1')
    expect(await second).toBeUndefined()
    expect(result.current.inFlight).toBe(false)
  })

  it('lets the next press through once the first has settled', async () => {
    const { result } = renderHook(() => useSubmitGuard())
    const send = vi.fn(async () => 'done')

    await act(() => result.current.guard(send))
    await act(() => result.current.guard(send))
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('passes a failure on, and opens again after it', async () => {
    const { result } = renderHook(() => useSubmitGuard())
    const failure = new Error('No connection')

    await act(async () => {
      await expect(
        result.current.guard(() => Promise.reject(failure))
      ).rejects.toBe(failure)
    })
    expect(result.current.inFlight).toBe(false)
    await act(async () => {
      expect(await result.current.guard(async () => 'again')).toBe('again')
    })
  })

  it('opens again after a send that throws before it returns a promise', async () => {
    const { result } = renderHook(() => useSubmitGuard())
    await act(async () => {
      await expect(
        result.current.guard(() => {
          throw new Error('bad input')
        })
      ).rejects.toThrow('bad input')
    })
    await act(async () => {
      expect(await result.current.guard(async () => 'again')).toBe('again')
    })
  })
})
