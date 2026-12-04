'use client'

import { Check, Copy, KeyRound } from 'lucide-react'
import { useState } from 'react'

import { Button, useAnnounce } from '@acme/ui'

import { DemoAuthenticatorStatus } from './DemoAuthenticatorStatus'
import { useDemoAuthenticator } from './use-demo-authenticator'

/**
 * The demo's authenticator app, at the bottom of the app and the ops
 * console: the code a demo person's app would show right now, how long
 * it lasts, and a button that copies it. It sits in the flow of the
 * page, at its end, and sticks to the bottom while the page scrolls, so
 * it never covers the page's content: the page ends above it. It stays
 * under the page's menus and dialogs. While the step-up dialog is open,
 * the dialog shows the same code itself (DemoCodeHelp).
 *
 * It renders nothing for someone who has no demo authenticator.
 */
export function DemoAuthenticatorPanel() {
  const announce = useAnnounce()
  const view = useDemoAuthenticator()
  const [copiedCode, setCopiedCode] = useState<string | null>(null)

  if (view.status === 'gone') return null
  const code = view.status === 'ready' ? view.code : undefined
  // A new code is not copied yet
  const copied = code !== undefined && copiedCode === code

  const copy = async () => {
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(code)
      announce('Code copied.')
    } catch {
      announce('Copying did not work. Type the code instead.')
    }
  }

  return (
    <aside
      aria-label="Demo authenticator"
      className="sticky bottom-0 z-40 border-t border-border bg-surface shadow-raised"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 sm:px-6">
        <KeyRound aria-hidden className="size-4 shrink-0 text-brand-fg" />
        <DemoAuthenticatorStatus view={view} />
        <Button variant="outline" size="sm" disabled={!code} onClick={copy}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <p className="basis-full text-caption text-fg-subtle sm:basis-auto">
          Demo authenticator. A real product would ask your own authenticator
          app.
        </p>
      </div>
    </aside>
  )
}
