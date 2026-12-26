'use client'

import { QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { createQueryClient } from '~lib/api/query-policy'

/**
 * What the sign-in pages need around them: a query cache with nobody in it.
 * It ends with the page. Whoever gets in meets the one of the app
 * (AppProviders).
 */
export function SignedOutProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient)
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
}
