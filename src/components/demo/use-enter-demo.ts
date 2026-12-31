'use client'

import { useState } from 'react'

import type { PersonaKey } from '~domain/demo/personas'
import { BUSINESS_START_PATH, VISITOR_START_PATH } from '~domain/demo/visitors'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'

import { goTo } from './navigate'

/**
 * Who to be: one of the personas, a customer this browser started before,
 * by their user id, or a new customer of one's own, for oneself or for a
 * business. The two start as the same new customer: the application they
 * save first makes the difference.
 */
export type DemoEntry =
  | { persona: PersonaKey }
  | { visitor: string }
  | 'new_customer'
  | 'new_business'

/**
 * Signs the visitor in as someone and opens `to` (for a new customer,
 * onboarding). Nothing moves before the server has answered, and the
 * button stays busy while the next page loads. A refusal is shown in
 * the server's words. `then` runs in between, with the time of the
 * sign-in by the server's clock.
 */
export function useEnterDemo() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const enter = async (
    entry: DemoEntry,
    to?: string,
    then?: (signedInAt: Date) => void
  ) => {
    if (pending) return
    setPending(true)
    setError(null)
    try {
      if (typeof entry === 'string') {
        await api.POST('/api/demo/visitors')
        goTo(
          entry === 'new_business' ? BUSINESS_START_PATH : VISITOR_START_PATH
        )
      } else if ('visitor' in entry) {
        await api.POST('/api/demo/visitors/continue', { body: entry })
        goTo(to ?? '/app')
      } else {
        const { data } = await api.POST('/api/demo/sign-in', {
          body: { persona: entry.persona },
        })
        if (!data) throw new Error('No answer')
        then?.(new Date(data.signedInAt))
        goTo(to ?? '/app')
      }
    } catch (failure) {
      setPending(false)
      setError(errorMessage(failure))
    }
  }

  return { enter, pending, error }
}
