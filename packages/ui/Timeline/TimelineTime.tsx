'use client'

import { useSyncExternalStore } from 'react'

const noChanges = () => () => {}

/**
 * False while the server renders and while the browser hydrates that
 * render, true from then on. A list drawn in the browser alone is true
 * from the start.
 */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noChanges,
    () => true,
    () => false
  )
}

const FIELDS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
}

export interface TimelineTimeProps {
  /** The moment, as an ISO string. */
  dateTime: string
  locale: string
  /** The zone the caller asked for, if any. */
  timeZone?: string
  className?: string
}

/**
 * The time of one step.
 *
 * What the server writes is a placeholder. Node and the browser can
 * word the same time differently, because their Intl data differs:
 * Safari writes "Mar 1, 2026 at 10:00 AM" where Node writes "Mar 1,
 * 2026, 10:00 AM". So the browser keeps the server's text while it
 * hydrates, with no warning for that one text, and writes its own once
 * the page is live, in every case:
 *
 * - Given a zone, the time is in that zone on both sides, only worded
 *   by whichever side wrote it last.
 * - Without one, the time is meant for the viewer's zone, which the
 *   server does not know. The server writes it in UTC with the zone
 *   named, as in "Mar 1, 2026, 10:00 AM UTC", and the browser then
 *   writes it in the viewer's own zone.
 *
 * The text stays in place the whole time, so the layout does not jump.
 */
export function TimelineTime({
  dateTime,
  locale,
  timeZone,
  className,
}: TimelineTimeProps) {
  const hydrated = useHydrated()
  const options: Intl.DateTimeFormatOptions =
    timeZone !== undefined
      ? { ...FIELDS, timeZone }
      : hydrated
        ? FIELDS
        : { ...FIELDS, timeZone: 'UTC', timeZoneName: 'short' }

  return (
    <time
      // A new element once live: React then writes the browser's text,
      // even where it reads the same as what hydration assumed
      key={hydrated ? 'live' : 'server'}
      dateTime={dateTime}
      className={className}
      // The server's words may not be the browser's. They are replaced
      // right after hydration.
      suppressHydrationWarning
    >
      {new Intl.DateTimeFormat(locale, options).format(new Date(dateTime))}
    </time>
  )
}
