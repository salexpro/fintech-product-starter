'use client'

import {
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react'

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
   * puts the sentence under the controls and gives it to each of them
   * as its description. `none` shows nothing, for a caller that places
   * it itself with useCapability and ties it to its controls.
   */
  hint?: 'below' | 'none'
  className?: string
}

/** Everything inside that a person can act on or type into. */
const CONTROLS =
  'button, input, select, textarea, a[href], [role="button"], [role="link"]'

/** The controls that set an action off. The rest are fields. */
const TRIGGERS = [
  'button',
  'input[type="submit"]',
  'input[type="button"]',
  'input[type="reset"]',
  'input[type="image"]',
  'a[href]',
  '[role="button"]',
  '[role="link"]',
].join(', ')

/** Marks what the gate changed on a control, so it undoes only that. */
const HELD = 'data-action-gate'

type Control = HTMLElement & { disabled?: boolean }

function hold(control: Control, describedBy: string | null) {
  if (control.hasAttribute(HELD)) return
  if (control.matches(TRIGGERS)) {
    // Natively disabled already, by its own page: leave it so
    if (control.disabled) return
    if (control.getAttribute('aria-disabled') === 'true') return
    control.setAttribute('aria-disabled', 'true')
    control.setAttribute(HELD, 'aria')
  } else {
    if (control.disabled) return
    control.disabled = true
    control.setAttribute(HELD, 'disabled')
  }
  if (describedBy) {
    const ids = (control.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
    control.setAttribute('aria-describedby', [...ids, describedBy].join(' '))
  }
}

function release(control: Control, describedBy: string | null) {
  const held = control.getAttribute(HELD)
  if (!held) return
  if (held === 'aria') control.removeAttribute('aria-disabled')
  else control.disabled = false
  control.removeAttribute(HELD)
  if (describedBy) {
    const ids = (control.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter((id) => id && id !== describedBy)
    if (ids.length > 0) control.setAttribute('aria-describedby', ids.join(' '))
    else control.removeAttribute('aria-describedby')
  }
}

/**
 * Wraps the controls of an action a customer may or may not be allowed
 * to take, such as a Withdraw button.
 *
 * - Allowed: the children, as they are.
 * - Not allowed: the same children, held, with the reason under them.
 *   The person sees what the product can do and why they cannot do it
 *   yet, instead of a button that is missing or one that fails after a
 *   click.
 *
 * How a closed gate holds its children, and why:
 *
 * - A button or a link stays focusable and gets `aria-disabled` and
 *   the reason as its own description. A natively disabled button is
 *   skipped by the Tab key and never announced, so a person on a
 *   keyboard or a screen reader would not learn why it is off. This
 *   way they land on it and hear "Withdraw, unavailable" and the
 *   reason.
 * - A field, such as an amount, is natively disabled and described.
 *   There is nothing to type for an action that is closed.
 * - Every way of setting the action off is blocked on the gate itself,
 *   before it reaches the controls: a click, Enter and Space, and the
 *   submit of a form inside. A link inside is held as well.
 *
 * The gate finds the controls in what it renders, also those that
 * appear later, and undoes only what it changed when it opens. A
 * control the page disabled itself stays disabled.
 *
 * Like PermissionGate it is a convenience, not a control. The server
 * asks requireCapability on the write itself, and a person who gets
 * past this gate by editing the page is refused there.
 *
 * It fails closed: while the answer is unknown, or could not be
 * loaded, the children are held.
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
  const group = useRef<HTMLFieldSetElement>(null)
  const describedBy = shown ? hintId : null

  useLayoutEffect(() => {
    const root = group.current
    if (!root || allowed) return
    const controls = () => root.querySelectorAll<Control>(CONTROLS)
    const holdAll = () => {
      for (const control of controls()) hold(control, describedBy)
    }
    holdAll()
    // Controls a child renders later, such as a field that opens up
    const observer = new MutationObserver(holdAll)
    observer.observe(root, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      for (const control of controls()) release(control, describedBy)
    }
  }, [allowed, describedBy])

  const block = (event: SyntheticEvent) => {
    if (allowed) return
    event.preventDefault()
    event.stopPropagation()
  }
  const blockKeys = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') block(event)
  }

  return (
    <div
      data-action={action}
      data-allowed={allowed}
      data-reason={reason ?? undefined}
      className={cn(
        'flex flex-col gap-2',
        // A held button looks as off as a disabled one
        '[&_[data-action-gate]]:cursor-not-allowed [&_[data-action-gate]]:opacity-50',
        className
      )}
      onClickCapture={block}
      onKeyDownCapture={blockKeys}
      onSubmitCapture={block}
    >
      <fieldset
        ref={group}
        aria-busy={pending || undefined}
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
