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
   * shows the sentence under the controls. `above` is for a page that says
   * it over the form already (GateNotice): here it is for a screen reader
   * alone. `none` shows nothing, for a caller that places it itself with
   * useCapability.
   */
  hint?: 'below' | 'above' | 'none'
  className?: string
}

/**
 * Wraps the controls of an action a customer may or may not be allowed
 * to take, such as a Withdraw button.
 *
 * - Allowed: the children, as they are.
 * - Not allowed: the same children, disabled, with the reason. The
 *   person sees what the product can do and why they cannot do it yet,
 *   instead of a button that is missing or one that fails after a
 *   click.
 *
 * The controls are natively disabled, by a `<fieldset disabled>`
 * around them. That is how HTML disables every button and field inside
 * at once, and nothing in the page can set one off: not a click, a key,
 * a submit or a control that handles its own pointer events. It holds
 * in the markup the server sends, before the page is live, it nests,
 * and a control the page disables itself stays disabled when the gate
 * opens. Keeping the button focusable instead was tried, and every
 * patch to it left another way through.
 *
 * A disabled control is skipped by the Tab key, so the reason does not
 * live on it. It is a note of its own, outside the fieldset so it is
 * never disabled, and placed before the controls in the reading order,
 * so a screen reader reaches it first. It is also the description of
 * the fieldset, a group, which a screen reader announces on the way in.
 * On screen it shows under the controls. That the account is paused is said
 * over every page already, so here it is the description alone.
 *
 * A link is not a form control and stays live, so put the action
 * behind a button.
 *
 * Like PermissionGate it is a convenience, not a control. The server
 * asks requireCapability on the write itself, and a person who gets
 * past this gate by editing the page is refused there.
 *
 * It fails closed: until the page is live, and while the answer is unknown
 * or could not be loaded, the children are disabled.
 */
export function ActionGate({
  action,
  children,
  hint = 'below',
  className,
}: ActionGateProps) {
  const { allowed, pending, reason, message } = useCapability(action)
  const hintId = useId()
  const says = hint !== 'none' && !allowed ? message : null
  // Said over every page of the app already (PausedLine). Here it is for a
  // screen reader alone, on the way into the controls
  const isOverPage =
    reason === 'ACCOUNT_RESTRICTED' || (hint === 'above' && reason !== null)
  const shown = says !== null && !isOverPage

  return (
    <div
      data-action={action}
      data-allowed={allowed}
      data-reason={reason ?? undefined}
      // The note comes first in the reading order and shows below
      className={cn('flex flex-col-reverse gap-2', className)}
    >
      {shown && (
        <p id={hintId} role="note" className="text-body-sm text-fg-muted">
          {message}
        </p>
      )}
      <fieldset
        disabled={!allowed}
        aria-busy={pending || undefined}
        aria-describedby={shown ? hintId : undefined}
        aria-description={isOverPage ? (says ?? undefined) : undefined}
        // Open in a moment, so it looks open. If the moment gets long, it does
        // not: a form that takes no press has to look like one
        className="m-0 min-w-0 border-0 p-0 aria-busy:animate-closed-late"
      >
        {children}
      </fieldset>
    </div>
  )
}
