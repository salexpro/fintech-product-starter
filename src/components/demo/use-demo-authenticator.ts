'use client'

import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { $api } from '~lib/api/client'
import { isApiError } from '~lib/api/errors'

const SECOND = 1000

const readingQuery = $api.queryOptions('get', '/api/demo/authenticator', {})

/** 123456 as "123 456", the way authenticator apps show it. */
export const groupCode = (code: string) =>
  `${code.slice(0, 3)} ${code.slice(3)}`

/**
 * The seconds a reading has left at `now`, counted from the moment it
 * arrived. A clock that has not ticked since does not add any.
 */
export function secondsLeftOf(
  reading: { secondsLeft: number },
  readAt: number,
  now: number
): number {
  const elapsed = Math.max(0, now - readAt)
  return Math.max(
    0,
    Math.ceil((reading.secondsLeft * SECOND - elapsed) / SECOND)
  )
}

/** Not found: no demo authenticator. Unauthenticated: no session. */
const isGone = (error: unknown) =>
  isApiError(error) && (error.status === 404 || error.status === 401)

const isTooMany = (error: unknown) => isApiError(error) && error.status === 429

/** How long a 429 asked to wait, in seconds. */
const waitOf = (error: unknown) =>
  isApiError(error) ? Math.max(1, error.retryAfterSeconds ?? 30) : 30

export type DemoAuthenticatorView =
  /** Nobody to show a code to: no demo authenticator, or signed out. */
  | { status: 'gone' }
  | { status: 'loading' }
  /** Asked too often. It asks again by itself after the wait. */
  | { status: 'waiting'; seconds: number }
  /** Something else went wrong. It asks again by itself. */
  | { status: 'failed' }
  /** `used`: this session has used the code, and it works once. */
  | { status: 'ready'; code: string; left: number; used: boolean }

/**
 * The code a demo person's authenticator app shows now, for the step-up
 * dialog. It asks again when the code runs out, after the wait a 429
 * names, and in a few seconds after any other failure. Not found or signed
 * out, it stops asking.
 */
export function useDemoAuthenticator(): DemoAuthenticatorView {
  const reading = useQuery({
    ...readingQuery,
    staleTime: 0,
    // A dialog that opens again asks first: the code may be used by now
    gcTime: 0,
    // A 4xx is an answer, and the interval below asks again when it
    // makes sense to
    retry: (failures, error) =>
      failures < 2 && !(isApiError(error) && error.status < 500),
    refetchInterval: (query) => {
      const { data, error } = query.state
      if (isGone(error)) return false
      if (isTooMany(error)) return waitOf(error) * SECOND
      if (error) return 10 * SECOND
      return data ? data.secondsLeft * SECOND + 250 : false
    },
  })
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), SECOND)
    return () => clearInterval(timer)
  }, [])

  const { error, data } = reading
  if (isGone(error)) return { status: 'gone' }
  if (isTooMany(error)) {
    const until = reading.errorUpdatedAt + waitOf(error) * SECOND
    return {
      status: 'waiting',
      seconds: Math.max(
        1,
        Math.ceil((until - Math.max(now, reading.errorUpdatedAt)) / SECOND)
      ),
    }
  }
  if (data) {
    return {
      status: 'ready',
      code: data.code,
      left: secondsLeftOf(data, reading.dataUpdatedAt, now),
      used: data.used,
    }
  }
  return error ? { status: 'failed' } : { status: 'loading' }
}
