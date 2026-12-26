'use client'

import type { ReactNode } from 'react'

import { Button, cn, type ButtonProps } from '@acme/ui'
import { writeTourMark } from '~lib/demo/tour-mark'

import { useEnterDemo, type DemoEntry } from './use-enter-demo'

/**
 * A button on the demo page that signs the visitor in as someone and
 * takes them in: "Start the tour", "Continue as Jordan", "Start as a new
 * customer".
 */
export function EnterButton({
  entry,
  to,
  startsTour = false,
  className,
  children,
  ...look
}: {
  entry: DemoEntry
  /** Where to go once signed in. A new customer always starts onboarding. */
  to?: string
  /** Starts the tour with it, or starts it again. */
  startsTour?: boolean
  children: ReactNode
} & Pick<ButtonProps, 'variant' | 'size' | 'fullWidth' | 'className'>) {
  const { enter, pending, error } = useEnterDemo()
  const start = (startedAt: Date) =>
    writeTourMark({ startedAt, reached: 'send' })
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <Button
        {...look}
        loading={pending}
        onClick={() => void enter(entry, to, startsTour ? start : undefined)}
      >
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
