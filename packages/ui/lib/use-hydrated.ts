'use client'

import { useSyncExternalStore } from 'react'

const noChanges = () => () => {}

/**
 * False while the server renders and while the browser hydrates that
 * render, true from then on. What is drawn in the browser alone is true
 * from the start.
 *
 * For text that only the browser can write, such as a time in the zone
 * of the person who reads it.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noChanges,
    () => true,
    () => false
  )
}
