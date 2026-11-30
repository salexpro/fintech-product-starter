'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

export interface SubmitGuard {
  /**
   * Runs `send` unless a send of this guard is still in flight. Answers
   * what `send` answered, or undefined for a call it did not send. A
   * failure of `send` is passed on.
   */
  guard<T>(send: () => Promise<T>): Promise<T | undefined>
  /** True from the call until `send` settles. For `disabled` and spinners. */
  inFlight: boolean
}

/**
 * One send at a time for a money form.
 *
 * A form that disables its button while a write is in flight reads
 * `disabled` from its last render. Two clicks in one frame both find the
 * button enabled, and both send. The scope in writePolicy then runs them
 * one after the other, but the first releases its idempotency key when
 * it succeeds, so the second goes out under a new key and the server
 * does it twice: two orders, two deposits.
 *
 * The guard keeps a ref, set synchronously before `send` and cleared
 * when it settles, so the second click in the same frame sends nothing.
 * `inFlight` is the same fact as state, for the next render.
 *
 *     const { guard, inFlight } = useSubmitGuard()
 *     const submit = () => guard(() => place.mutateAsync(values))
 *     <Button disabled={inFlight} onClick={submit}>Place order</Button>
 *
 * The idempotency key still does its own work: a send that failed keeps
 * its key, so pressing again repeats the same request.
 */
export function useSubmitGuard(): SubmitGuard {
  const sending = useRef(false)
  const mounted = useRef(true)
  const [inFlight, setInFlight] = useState(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const guard = useCallback(async <T>(send: () => Promise<T>) => {
    if (sending.current) return undefined
    sending.current = true
    setInFlight(true)
    try {
      return await send()
    } finally {
      sending.current = false
      if (mounted.current) setInFlight(false)
    }
  }, [])

  return { guard, inFlight }
}
