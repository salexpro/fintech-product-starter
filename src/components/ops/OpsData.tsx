import { HydrationBoundary } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { InBrowser } from '~components/app/InBrowser'
import { seededState } from '~server/pages/seed'

/**
 * A part of a console page together with what it asks the API first, so it
 * is whole from its first look and nothing loads or moves. From then on its
 * queries ask by themselves, as they always do.
 */
export async function OpsData({
  seeds,
  children,
}: {
  seeds: Parameters<typeof seededState>[0]
  children: ReactNode
}) {
  return (
    <HydrationBoundary state={await seededState(seeds)}>
      <InBrowser>{children}</InBrowser>
    </HydrationBoundary>
  )
}
