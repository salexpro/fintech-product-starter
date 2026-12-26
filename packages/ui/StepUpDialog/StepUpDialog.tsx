'use client'

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'

import { Button } from '../Button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../Dialog'
import { Divider } from '../Divider'
import { Field } from '../Field'
import { LoadingSpinner } from '../LoadingSpinner'
import { OTPInput } from '../OTPInput'

/** What `codeHelp` can do with the dialog's code field. */
export interface StepUpCodeField {
  /**
   * Puts a code in the field and moves the focus to Verify. Nothing is
   * sent until the person presses it.
   */
  fill: (code: string) => void
}

export interface StepUpDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Name what is approved, such as "Send 5.00 ACUSD", when it is one thing. */
  title?: ReactNode
  /**
   * What the person checks before they give the code, such as who a payment
   * goes to: an InfoList. It is read out with the description.
   */
  details?: ReactNode
  /** How to verify and what for, in a sentence. */
  description?: ReactNode
  /**
   * `ready` shows the code field. `loading` waits to learn how the
   * person can verify. `unavailable` says they have no way to yet.
   */
  state?: 'ready' | 'loading' | 'unavailable'
  /**
   * Checks the code. Resolve once the server has confirmed it, and the
   * dialog closes. Reject, and it stays open, clears the code and shows
   * what `describeError` returns.
   */
  onVerify: (code: string) => Promise<void>
  /**
   * Offers a passkey above the code field. Runs when its button is
   * pressed, and works like `onVerify`: resolve once the server has
   * confirmed it, and reject to stay open. The person can then go on
   * with the code.
   */
  onUsePasskey?: () => Promise<void>
  passkeyLabel?: string
  /**
   * Turn off for someone who has a passkey and no authenticator app:
   * there is no code they could enter.
   */
  codeField?: boolean
  /** Turns a rejection into the message under the field or the passkey. */
  describeError?: (error: unknown) => ReactNode
  /** Shown instead of the field when the state is `unavailable`. */
  unavailable?: ReactNode
  codeLength?: number
  /**
   * Shown under the code field, inside the dialog, to help the person
   * get their code: for one, the demo's stand-in for an authenticator
   * app. It can put a code in the field with `fill`. Being inside the
   * dialog, it can be read, pressed and reached by keyboard while the
   * dialog keeps everything else out of reach.
   */
  codeHelp?: (field: StepUpCodeField) => ReactNode
  codeLabel?: ReactNode
  verifyLabel?: string
  cancelLabel?: string
}

/** The caller's help under the field, given what it can do with it. */
function CodeHelp({
  render,
  fill,
}: {
  render: (field: StepUpCodeField) => ReactNode
  fill: StepUpCodeField['fill']
}) {
  return <>{render({ fill })}</>
}

const defaultError = () =>
  'That code is not right. Check the app and try again.'

/**
 * Asks for a fresh code before a sensitive action goes ahead.
 *
 * It never decides anything: the code goes to `onVerify`, and only its
 * answer closes the dialog. While a check is running the dialog cannot
 * be closed, so a person is not left wondering whether it went through.
 * The code is sent as soon as the last digit is in.
 *
 * With `onUsePasskey`, a passkey is offered first and the code under it.
 *
 * A code that approves one payment says which: the amount in the `title`,
 * and who gets it in the `details`, above the code.
 */
export function StepUpDialog({
  open,
  onOpenChange,
  title = 'Verify it is you',
  details,
  description = 'Enter the 6-digit code from your authenticator app.',
  state = 'ready',
  onVerify,
  onUsePasskey,
  passkeyLabel = 'Use a passkey',
  codeField = true,
  describeError = defaultError,
  unavailable = 'Set up an authenticator app first. You can do that in your security settings.',
  codeLength = 6,
  codeHelp,
  codeLabel = 'Authenticator code',
  verifyLabel = 'Verify',
  cancelLabel = 'Cancel',
}: StepUpDialogProps) {
  const [code, setCode] = useState('')
  const [checking, setChecking] = useState<'code' | 'passkey' | null>(null)
  const pending = checking !== null
  const [passkeyError, setPasskeyError] = useState<ReactNode>(null)
  const [error, setError] = useState<ReactNode>(null)
  const input = useRef<HTMLInputElement>(null)
  const verifyButton = useRef<HTMLButtonElement>(null)
  const passkeyButton = useRef<HTMLButtonElement>(null)
  const offersPasskey = onUsePasskey !== undefined
  const offersCode = state === 'ready' && codeField
  // Set by `fill`: Verify takes the focus once the code is in, and so
  // is enabled
  const focusVerify = useRef(false)

  // The dialog can open before it knows how the person can verify. The
  // first way to do it takes the focus when it appears, not the Cancel
  // button that happened to be there first.
  useEffect(() => {
    if (!open || state !== 'ready') return
    ;(offersPasskey ? passkeyButton : input).current?.focus()
  }, [open, state, offersPasskey])

  useEffect(() => {
    if (!focusVerify.current || code.length !== codeLength) return
    focusVerify.current = false
    verifyButton.current?.focus()
  }, [code, codeLength])

  const fill = (value: string) => {
    if (pending) return
    const digits = value.replace(/\D/g, '').slice(0, codeLength)
    focusVerify.current = digits.length === codeLength
    setCode(digits)
    setError(null)
  }

  const changeOpen = (next: boolean) => {
    if (pending) return
    if (!next) {
      setCode('')
      setError(null)
      setPasskeyError(null)
    }
    onOpenChange(next)
  }

  const verify = async (value: string) => {
    if (pending || value.length !== codeLength) return
    setChecking('code')
    setError(null)
    setPasskeyError(null)
    try {
      await onVerify(value)
      setChecking(null)
      setCode('')
      onOpenChange(false)
    } catch (failure) {
      setChecking(null)
      setCode('')
      setError(describeError(failure))
      // Back to the field, ready for the next code
      requestAnimationFrame(() => input.current?.focus())
    }
  }

  const applyPasskey = async () => {
    if (pending || !onUsePasskey) return
    setChecking('passkey')
    setError(null)
    setPasskeyError(null)
    try {
      await onUsePasskey()
      setChecking(null)
      setCode('')
      onOpenChange(false)
    } catch (failure) {
      setChecking(null)
      setPasskeyError(describeError(failure))
      // The other way is right there, or there is only this one
      requestAnimationFrame(() =>
        (input.current ?? passkeyButton.current)?.focus()
      )
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void verify(code)
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        size="sm"
        showClose={!pending}
        onInteractOutside={(event) => pending && event.preventDefault()}
        onEscapeKeyDown={(event) => pending && event.preventDefault()}
        onOpenAutoFocus={(event) => {
          // Straight to the first way to verify, not to the close button
          if (state !== 'ready') return
          event.preventDefault()
          ;(offersPasskey ? passkeyButton : input).current?.focus()
        }}
      >
        <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
          <DialogHeader>
            <span
              aria-hidden
              className="mb-2 grid size-10 place-items-center rounded-control bg-brand-subtle text-brand-fg [&_svg]:size-5"
            >
              <ShieldCheck />
            </span>
            <DialogTitle>{title}</DialogTitle>
            {details ? (
              <DialogDescription asChild>
                {/* As wide as the code field: the header leaves room for
                    the close button, which is above this */}
                <div className="-mr-8 flex flex-col gap-3">
                  <div className="mt-1.5 border-y border-border py-3">
                    {details}
                  </div>
                  <p>{description}</p>
                </div>
              </DialogDescription>
            ) : (
              <DialogDescription>{description}</DialogDescription>
            )}
          </DialogHeader>
          <DialogBody className="flex flex-col gap-3">
            {state === 'loading' && (
              <div className="flex h-14 items-center text-fg-subtle">
                <LoadingSpinner label="Loading" />
              </div>
            )}
            {state === 'unavailable' && (
              <p role="status" className="text-body-sm text-fg-muted">
                {unavailable}
              </p>
            )}
            {state === 'ready' && offersPasskey && (
              <>
                <Button
                  ref={passkeyButton}
                  variant="outline"
                  fullWidth
                  loading={checking === 'passkey'}
                  disabled={checking === 'code'}
                  onClick={() => void applyPasskey()}
                >
                  <KeyRound aria-hidden />
                  {passkeyLabel}
                </Button>
                {passkeyError && (
                  <p role="alert" className="text-caption text-danger-100">
                    {passkeyError}
                  </p>
                )}
                {offersCode && <Divider label="or" />}
              </>
            )}
            {offersCode && (
              <Field
                label={codeLabel}
                error={error ? <span role="alert">{error}</span> : undefined}
              >
                <OTPInput
                  ref={input}
                  value={code}
                  onValueChange={(value) => {
                    setCode(value)
                    if (error) setError(null)
                  }}
                  onComplete={(value) => void verify(value)}
                  length={codeLength}
                  readOnly={pending}
                  aria-busy={pending || undefined}
                />
              </Field>
            )}
            {offersCode && codeHelp && (
              <CodeHelp render={codeHelp} fill={fill} />
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => changeOpen(false)}
            >
              {state === 'unavailable' ? 'Close' : cancelLabel}
            </Button>
            {state !== 'unavailable' && codeField && (
              <Button
                ref={verifyButton}
                type="submit"
                loading={checking === 'code'}
                disabled={
                  (pending && checking !== 'code') ||
                  state !== 'ready' ||
                  code.length !== codeLength
                }
              >
                {verifyLabel}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
