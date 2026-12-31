'use client'

import type { ReactNode } from 'react'

import { LoadingSpinner, useHydrated } from '@acme/ui'

/**
 * Leaves what is in it to the browser.
 *
 * The console writes every time in the zone of the person who reads it, also
 * in the middle of a sentence, and the server does not know that zone. So on
 * the first page of a visit the server leaves this part out, and the browser
 * draws it in one go: its data came with the page (OpsData). From one page to
 * the next the browser draws all of it anyway, and nothing here waits.
 *
 * The spinner is for a slow phone. It takes a moment to show, so most people
 * never see it.
 */
export function InBrowser({ children }: { children: ReactNode }) {
  if (useHydrated()) return children
  return (
    <div className="grid min-h-[50dvh] animate-appear-late place-items-center text-fg-subtle">
      <LoadingSpinner size="lg" />
    </div>
  )
}
