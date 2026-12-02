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
   * resolves; if it rejects, the dialog stays open with an error.
   */
  onConfirm: () => void | Promise<void>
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

  const changeOpen = (next: boolean) => {
    if (pending) return
    if (!next) setFailed(false)
    onOpenChange(next)
  }

  const confirm = async () => {
    setPending(true)
    setFailed(false)
    try {
      await onConfirm()
      setPending(false)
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
        {(children || failed) && (
          <DialogBody className="flex flex-col gap-3">
            {children}
            {failed && (
              <p role="alert" className="text-body-sm text-danger-100">
                {errorMessage}
              </p>
            )}
          </DialogBody>
        )}
        <DialogFooter className={children || failed ? undefined : 'pt-4'}>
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
            onClick={confirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
