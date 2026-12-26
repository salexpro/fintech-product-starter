'use client'

import { KeyRound } from 'lucide-react'
import { useId, useState } from 'react'

import { Button, type StepUpCodeField } from '@acme/ui'

import { DemoAuthenticatorStatus } from './DemoAuthenticatorStatus'
import { groupCode, useDemoAuthenticator } from './use-demo-authenticator'

/**
 * The demo's authenticator inside the step-up dialog, under its code
 * field: the code of the moment, its seconds left, and "Use this code",
 * which puts it in the field and moves the focus to Verify. Being in
 * the dialog, it can be read, pressed and reached by keyboard while the
 * dialog is open, which nothing outside it can be.
 *
 * What it did is said in a polite live region inside the dialog: one
 * outside would be hidden from a screen reader while the dialog is
 * open.
 */
export function DemoCodeHelp({ fill }: StepUpCodeField) {
  const view = useDemoAuthenticator()
  const titleId = useId()
  const [said, setSaid] = useState('')

  if (view.status === 'gone') return null

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-2 rounded-control border border-border bg-surface-muted p-3"
    >
      <p id={titleId} className="flex items-center gap-1.5 text-label">
        <KeyRound aria-hidden className="size-4 text-brand-fg" />
        Demo authenticator
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <DemoAuthenticatorStatus view={view} />
        {view.status === 'ready' && (
          <Button
            variant="secondary"
            size="sm"
            disabled={view.used}
            onClick={() => {
              fill(view.code)
              setSaid(
                `Code ${groupCode(view.code)} is in the field. Press Verify.`
              )
            }}
          >
            Use this code
          </Button>
        )}
      </div>
      <p className="text-caption text-fg-subtle">
        {view.status === 'ready' && view.used ? (
          <>
            You used this code already, and each one works once. The next one
            comes in {view.left} s.
          </>
        ) : (
          <>
            Press <strong className="font-semibold">Use this code</strong>, then{' '}
            <strong className="font-semibold">Verify</strong>. A real product
            would ask your own authenticator app.
          </>
        )}
      </p>
      <span aria-live="polite" className="sr-only">
        {said}
      </span>
    </section>
  )
}
