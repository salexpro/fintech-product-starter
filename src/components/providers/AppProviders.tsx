'use client'

import { QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'

import { LiveRegion } from '@acme/ui'
import { StepUpProvider } from '~components/auth/StepUpProvider'
import { meQueryKey } from '~components/auth/use-me'
import { DemoCapsProvider } from '~components/demo/demo-caps'
import { knowTab } from '~lib/after-write'
import { createQueryClient } from '~lib/api/query-policy'
import type { Me } from '~lib/api/types'

/**
 * What the signed-in areas need around them: the query cache, seeded
 * with who is signed in, the step-up prompt, and the one live region
 * that useAnnounce speaks through. One per browser tab.
 */
export function AppProviders({
  me,
  demoCodes = false,
  demoCaps = false,
  children,
}: {
  /** Read on the server for this request. */
  me: Me
  /** The demo's authenticator in the step-up dialog (StepUpProvider). */
  demoCodes?: boolean
  /** The demo's caps in the money forms' hints (DemoCapsProvider). */
  demoCaps?: boolean
  children: ReactNode
}) {
  const router = useRouter()
  const [queryClient] = useState(() => {
    const client = createQueryClient()
    client.setQueryData(meQueryKey, me)
    return client
  })
  // What has to happen after a write (after-write.ts)
  useEffect(
    () =>
      knowTab({
        dropPages: () => router.refresh(),
        markOld: () =>
          void queryClient.invalidateQueries({ refetchType: 'none' }),
        askAgain: () => void queryClient.invalidateQueries(),
      }),
    [router, queryClient]
  )

  return (
    <QueryClientProvider client={queryClient}>
      <LiveRegion>
        <DemoCapsProvider on={demoCaps}>
          <StepUpProvider demoCodes={demoCodes}>{children}</StepUpProvider>
        </DemoCapsProvider>
      </LiveRegion>
    </QueryClientProvider>
  )
}
