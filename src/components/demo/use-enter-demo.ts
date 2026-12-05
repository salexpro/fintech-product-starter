'use client'

import { useState } from 'react'

import type { PersonaKey } from '~domain/demo/personas'
import { VISITOR_START_PATH } from '~domain/demo/visitors'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'

import { goTo } from './navigate'

/** Who to be: one of the personas, or a new customer of one's own. */
export type DemoEntry = { persona: PersonaKey } | 'new_customer'

/**
 * Signs the visitor in as someone and opens `to` (for a new customer,
 * onboarding). Nothing moves before the server has answered, and the
 * button stays busy while the next page loads. A refusal is shown in
 * the server's words.
 */
export function useEnterDemo() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const enter = async (entry: DemoEntry, to?: string) => {
    if (pending) return
    setPending(true)
    setError(null)
    try {
      if (entry === 'new_customer') {
        await api.POST('/api/demo/visitors')
        goTo(VISITOR_START_PATH)
      } else {
        await api.POST('/api/demo/sign-in', {
          body: { persona: entry.persona },
        })
        goTo(to ?? '/app')
      }
    } catch (failure) {
      setPending(false)
      setError(errorMessage(failure))
    }
  }

  return { enter, pending, error }
}
