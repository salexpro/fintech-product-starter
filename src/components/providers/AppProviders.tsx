'use client'

import { QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { StepUpProvider } from '~components/auth/StepUpProvider'
import { meQueryKey } from '~components/auth/use-me'
import { createQueryClient } from '~lib/api/query-policy'
import type { Me } from '~lib/api/types'

/**
 * What the signed-in areas need around them: the query cache, seeded
 * with who is signed in, and the step-up prompt. One per browser tab.
 */
export function AppProviders({
  me,
  children,
}: {
  /** Read on the server for this request. */
  me: Me
  children: ReactNode
}) {
  const [queryClient] = useState(() => {
    const client = createQueryClient()
    client.setQueryData(meQueryKey, me)
    return client
  })

  return (
    <QueryClientProvider client={queryClient}>
      <StepUpProvider>{children}</StepUpProvider>
    </QueryClientProvider>
  )
}
