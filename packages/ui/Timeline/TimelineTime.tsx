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
 * Given a zone, it writes the time in that zone, on the server and in
 * the browser alike.
 *
 * Without one, the time is meant for the viewer's zone, which the
 * server does not know. So the server writes it in UTC with the zone
 * named, as in "Mar 1, 2026, 10:00 AM UTC", and the browser writes the
 * same text while it hydrates, so nothing differs and React has nothing
 * to warn about. Once the page is live, the browser writes the time in
 * the viewer's own zone. The text stays in place the whole time, so the
 * layout does not jump.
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
    <time dateTime={dateTime} className={className}>
      {new Intl.DateTimeFormat(locale, options).format(new Date(dateTime))}
    </time>
  )
}
