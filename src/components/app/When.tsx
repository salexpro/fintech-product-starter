'use client'

import { useHydrated } from '@acme/ui'
import { dateWords, whenWords } from '~lib/when'

export interface WhenProps {
  /** An ISO string, as the API sends it. */
  at: string
  withTime?: boolean
  className?: string
}

/**
 * The text of a moment, and what React needs to know of it.
 *
 * The server does not know the zone of the person who reads, nor how
 * their browser words a time. It writes the date in UTC, the browser
 * keeps that text while it takes over the page, and then writes its own
 * (as TimelineTime in the kit).
 */
function useWords({ at, withTime = false }: WhenProps) {
  const isLive = useHydrated()
  const date = new Date(at)
  const now = new Date()
  return {
    key: isLive ? 'live' : 'server',
    text: isLive
      ? whenWords(date, now, { withTime })
      : dateWords(date, now, { withTime, timeZone: 'UTC' }),
  }
}

/** A moment in words: "Today, 1:26 AM", "Dec 23". */
export function When(props: WhenProps) {
  const { key, text } = useWords(props)
  return (
    <time
      key={key}
      dateTime={props.at}
      className={props.className}
      suppressHydrationWarning
    >
      {text}
    </time>
  )
}

/** The same words, for a place that is in a `<time>` already. */
export function WhenWords(props: WhenProps) {
  const { key, text } = useWords(props)
  return (
    <span key={key} className={props.className} suppressHydrationWarning>
      {text}
    </span>
  )
}

/** For the steps of a Timeline, so they write times as the page does. */
export const stepTime = (at: Date) => (
  <WhenWords at={at.toISOString()} withTime />
)
