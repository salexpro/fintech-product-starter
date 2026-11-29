'use client'

import { useId } from 'react'
import { ShieldCheck, ShieldEllipsis } from 'lucide-react'

import { Button, type ButtonProps } from '../Button'
import { Tooltip } from '../Tooltip'

export interface StepUpButtonProps extends Omit<ButtonProps, 'asChild'> {
  /**
   * A verification that covers this action is still fresh, so pressing
   * the button will not ask for a code.
   */
  verified?: boolean
  /** The verification prompt is open. Shows a spinner and ignores clicks. */
  verifying?: boolean
  /** Replaces the hint for the state the button is in. */
  hint?: string
}

const HINTS = {
  required: 'Asks for your authenticator code first',
  verified: 'You verified a moment ago',
} as const

/**
 * A button for an action that needs a fresh second factor. The shield
 * tells the person before they press it that a code will be asked for,
 * and changes once they have verified.
 *
 * It only shows the state. Whether a code is really needed is decided
 * by the server when the request arrives.
 */
export function StepUpButton({
  verified = false,
  verifying = false,
  hint,
  loading,
  children,
  'aria-describedby': describedBy,
  ...props
}: StepUpButtonProps) {
  const hintId = useId()
  const text = hint ?? (verified ? HINTS.verified : HINTS.required)

  return (
    <>
      <Tooltip content={text}>
        <Button
          {...props}
          loading={loading || verifying}
          data-step-up={verified ? 'verified' : 'required'}
          // The hint describes the button. Its name stays what it does.
          aria-describedby={[describedBy, hintId].filter(Boolean).join(' ')}
        >
          {verified ? (
            <ShieldCheck aria-hidden />
          ) : (
            <ShieldEllipsis aria-hidden />
          )}
          {children}
        </Button>
      </Tooltip>
      <span id={hintId} hidden>
        {text}
      </span>
    </>
  )
}
