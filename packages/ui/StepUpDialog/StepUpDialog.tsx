'use client'

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { ShieldCheck } from 'lucide-react'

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
import { Field } from '../Field'
import { LoadingSpinner } from '../LoadingSpinner'
import { OTPInput } from '../OTPInput'

export interface StepUpDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: ReactNode
  /** What the person is verifying for, in a sentence. */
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
  /** Turns a rejection into the message under the field. */
  describeError?: (error: unknown) => ReactNode
  /** Shown instead of the field when the state is `unavailable`. */
  unavailable?: ReactNode
  codeLength?: number
  codeLabel?: ReactNode
  verifyLabel?: string
  cancelLabel?: string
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
 */
export function StepUpDialog({
  open,
  onOpenChange,
  title = 'Verify it is you',
  description = 'Enter the 6-digit code from your authenticator app.',
  state = 'ready',
  onVerify,
  describeError = defaultError,
  unavailable = 'Set up an authenticator app first. You can do that in your security settings.',
  codeLength = 6,
  codeLabel = 'Authenticator code',
  verifyLabel = 'Verify',
  cancelLabel = 'Cancel',
}: StepUpDialogProps) {
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ReactNode>(null)
  const input = useRef<HTMLInputElement>(null)

  // The dialog can open before it knows how the person can verify. The
  // code field takes the focus when it appears, not the Cancel button
  // that happened to be there first.
  useEffect(() => {
    if (open && state === 'ready') input.current?.focus()
  }, [open, state])

  const changeOpen = (next: boolean) => {
    if (pending) return
    if (!next) {
      setCode('')
      setError(null)
    }
    onOpenChange(next)
  }

  const verify = async (value: string) => {
    if (pending || value.length !== codeLength) return
    setPending(true)
    setError(null)
    try {
      await onVerify(value)
      setPending(false)
      setCode('')
      onOpenChange(false)
    } catch (failure) {
      setPending(false)
      setCode('')
      setError(describeError(failure))
      // Back to the field, ready for the next code
      requestAnimationFrame(() => input.current?.focus())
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
          // Straight to the code, not to the close button
          if (state !== 'ready') return
          event.preventDefault()
          input.current?.focus()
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
            <DialogDescription>{description}</DialogDescription>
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
            {state === 'ready' && (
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
          </DialogBody>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => changeOpen(false)}
            >
              {state === 'unavailable' ? 'Close' : cancelLabel}
            </Button>
            {state !== 'unavailable' && (
              <Button
                type="submit"
                loading={pending}
                disabled={state !== 'ready' || code.length !== codeLength}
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
