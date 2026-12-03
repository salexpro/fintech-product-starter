'use client'

import { useQuery } from '@tanstack/react-query'
import { Check, Copy, KeyRound } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button, useAnnounce } from '@acme/ui'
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

/**
 * The demo's authenticator app: the code a demo person's app would show
 * right now, how long it lasts, and a button that copies it. It sits at
 * the bottom of the screen in the app and the ops console, in the flow
 * of the page, so it never covers the page's content.
 *
 * While a dialog asks for a one-time code, such as the step-up dialog,
 * it comes above the dimmed page (the `code-prompt` variant in
 * globals.css), so the code can be read and typed in. The dialog keeps
 * the keyboard and the pointer then, as a dialog must, so the copy
 * button steps aside: copy first and paste in the dialog, or type what
 * the panel shows.
 *
 * It asks the server for a new code when the old one runs out, and
 * renders nothing for someone who has no demo authenticator.
 */
export function DemoAuthenticatorPanel() {
  const announce = useAnnounce()
  const reading = useQuery({
    ...readingQuery,
    staleTime: 0,
    // Not found means this person has no demo authenticator. Asking
    // again gets the same answer.
    retry: (failures, error) =>
      failures < 2 && !(isApiError(error) && error.status < 500),
    // The next code is there when this one runs out
    refetchInterval: (query) =>
      query.state.data ? query.state.data.secondsLeft * SECOND + 250 : false,
  })
  const [now, setNow] = useState(() => Date.now())
  const [copiedCode, setCopiedCode] = useState<string | null>(null)

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), SECOND)
    return () => clearInterval(timer)
  }, [])

  const code = reading.data?.code
  // A new code is not copied yet
  const copied = code !== undefined && copiedCode === code

  if (isApiError(reading.error) && reading.error.status < 500) return null

  const left = reading.data
    ? secondsLeftOf(reading.data, reading.dataUpdatedAt, now)
    : null

  const copy = async () => {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(code)
      announce('Code copied.')
    } catch {
      announce('Copying did not work. Type the code instead.')
    }
  }

  return (
    <aside
      aria-label="Demo authenticator"
      className="sticky bottom-0 z-40 border-t border-border bg-surface shadow-raised code-prompt:z-60"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 sm:px-6">
        <KeyRound aria-hidden className="size-4 shrink-0 text-brand-fg" />
        {code ? (
          <p className="flex items-baseline gap-2">
            <span className="font-mono text-h4 tabular-nums">
              {groupCode(code)}
            </span>
            <span className="text-caption text-fg-muted tabular-nums">
              {left} s left
            </span>
          </p>
        ) : (
          <p className="text-body-sm text-fg-muted">
            {reading.isError
              ? 'The code could not be loaded. Trying again.'
              : 'Loading the code'}
          </p>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!code}
          onClick={copy}
          className="code-prompt:hidden"
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <p className="basis-full text-caption text-fg-subtle sm:basis-auto">
          Demo authenticator. A real product would ask your own authenticator
          app.
        </p>
      </div>
    </aside>
  )
}
