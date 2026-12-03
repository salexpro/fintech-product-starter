'use client'

import type { ReactNode } from 'react'

import { Button } from '@acme/ui'

import { useEnterDemo, type DemoEntry } from './use-enter-demo'

/**
 * A button on the demo page that signs the visitor in as someone and
 * takes them in: "Continue as Jordan", "Start as a new customer".
 */
export function EnterButton({
  entry,
  to,
  children,
}: {
  entry: DemoEntry
  /** Where to go once signed in. A new customer always starts onboarding. */
  to?: string
  children: ReactNode
}) {
  const { enter, pending, error } = useEnterDemo()
  return (
    <div className="flex flex-col gap-2">
      <Button fullWidth loading={pending} onClick={() => void enter(entry, to)}>
        {children}
      </Button>
      {error && (
        <p role="alert" className="text-body-sm text-danger-100">
          {error}
        </p>
      )}
    </div>
  )
}
