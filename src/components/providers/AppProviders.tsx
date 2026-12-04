'use client'

import { QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { LiveRegion } from '@acme/ui'
import { StepUpProvider } from '~components/auth/StepUpProvider'
import { meQueryKey } from '~components/auth/use-me'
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
  children,
}: {
  /** Read on the server for this request. */
  me: Me
  /** The demo's authenticator in the step-up dialog (StepUpProvider). */
  demoCodes?: boolean
  children: ReactNode
}) {
  const [queryClient] = useState(() => {
    const client = createQueryClient()
    client.setQueryData(meQueryKey, me)
    return client
  })

  return (
    <QueryClientProvider client={queryClient}>
      <LiveRegion>
        <StepUpProvider demoCodes={demoCodes}>{children}</StepUpProvider>
      </LiveRegion>
    </QueryClientProvider>
  )
}
