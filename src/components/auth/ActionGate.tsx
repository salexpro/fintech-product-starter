'use client'

import { useId, type ReactNode } from 'react'

import { cn } from '@acme/ui'
import type { Action } from '~domain/eligibility/capabilities'

import { useCapability } from './use-capabilities'

export interface ActionGateProps {
  /** What the controls inside do. */
  action: Action
  /** The controls: a button, a form, a link styled as a button. */
  children: ReactNode
  /**
   * Where the reason is shown when the action is not open. `below`
   * puts the sentence under the controls. `none` shows nothing, for a
   * caller that places it itself with useCapability.
   */
  hint?: 'below' | 'none'
  className?: string
}

/**
 * Wraps the controls of an action a customer may or may not be allowed
 * to take, such as a Withdraw button.
 *
 * - Allowed: the children, as they are.
 * - Not allowed: the same children, disabled, with the reason under
 *   them. The person sees what the product can do and why they cannot
 *   do it yet, instead of a button that is missing or one that fails
 *   after a click.
 *
 * Like PermissionGate it is a convenience, not a control. The server
 * asks requireCapability on the write itself, and a person who gets
 * past this gate by editing the page is refused there.
 *
 * It fails closed: while the answer is unknown, or could not be
 * loaded, the children are disabled.
 *
 * The children sit in a fieldset, which is how HTML disables every
 * button and field inside it at once. A link is not a form control and
 * stays live, so put the action behind a button.
 */
export function ActionGate({
  action,
  children,
  hint = 'below',
  className,
}: ActionGateProps) {
  const { allowed, pending, reason, message } = useCapability(action)
  const hintId = useId()
  const shown = hint === 'below' && !allowed && message !== null

  return (
    <div
      data-action={action}
      data-allowed={allowed}
      data-reason={reason ?? undefined}
      className={cn('flex flex-col gap-2', className)}
    >
      <fieldset
        disabled={!allowed}
        aria-busy={pending || undefined}
        aria-describedby={shown ? hintId : undefined}
        className="m-0 min-w-0 border-0 p-0"
      >
        {children}
      </fieldset>
      {shown && (
        <p id={hintId} className="text-body-sm text-fg-muted">
          {message}
        </p>
      )}
    </div>
  )
}
