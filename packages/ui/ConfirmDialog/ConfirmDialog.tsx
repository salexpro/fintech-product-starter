'use client'

import { useState, type ReactNode } from 'react'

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

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  /** Details to check before confirming, such as an InfoList summary. */
  children?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** danger styles the confirm button for actions that cannot be undone. */
  tone?: 'default' | 'danger'
  /**
   * Runs on confirm. While its promise is pending the button shows a
   * spinner and the dialog cannot close. It closes once the promise
   * resolves; if it rejects, the dialog stays open with an error. Once
   * it has resolved, the button stays disabled until the dialog opens
   * again, so a press while it closes runs nothing a second time.
   */
  onConfirm: () => void | Promise<void>
  /**
   * What the dialog says when the confirm failed. Left out, it says
   * that it did not go through. `null` says nothing: for a message that
   * no longer applies, such as a missing choice the person has now made.
   */
  errorMessage?: ReactNode
  /**
   * Runs once the dialog has gone, before focus goes back to what had
   * it when the dialog opened. A dialog that animates out goes a moment
   * after it closes, so this is the point where its focus work is done.
   * Call `event.preventDefault()` to send focus elsewhere yourself.
   */
  onCloseAutoFocus?: (event: Event) => void
}

/**
 * Asks before an action that matters. It closes only after the action
 * finishes, so a person never sees success before the server confirms it.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'default',
  onConfirm,
  errorMessage = 'That did not go through. Try again.',
  onCloseAutoFocus,
}: ConfirmDialogProps) {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  // A confirm that went through. The dialog takes a moment to go, and
  // its button must not run the action again meanwhile.
  const [done, setDone] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    // Opened again: a new decision
    if (open) setDone(false)
  }

  // A failure with nothing to say about it shows no empty alert
  const showError = failed && errorMessage !== null

  const changeOpen = (next: boolean) => {
    if (pending) return
    if (!next) setFailed(false)
    onOpenChange(next)
  }

  const confirm = async () => {
    if (pending || done) return
    setPending(true)
    setFailed(false)
    try {
      await onConfirm()
      setPending(false)
      setDone(true)
      onOpenChange(false)
    } catch {
      setPending(false)
      setFailed(true)
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        size="sm"
        showClose={!pending}
        onInteractOutside={(event) => pending && event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {(children || showError) && (
          <DialogBody className="flex flex-col gap-3">
            {children}
            {showError && (
              <p role="alert" className="text-body-sm text-danger-100">
                {errorMessage}
              </p>
            )}
          </DialogBody>
        )}
        <DialogFooter className={children || showError ? undefined : 'pt-4'}>
          <Button
            variant="ghost"
            disabled={pending}
            onClick={() => changeOpen(false)}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            loading={pending}
            disabled={done}
            onClick={confirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
