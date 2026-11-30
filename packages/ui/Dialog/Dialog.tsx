'use client'

import {
  useCallback,
  useLayoutEffect,
  useRef,
  type ComponentProps,
} from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { cva, type VariantProps } from 'class-variance-authority'
import { X } from 'lucide-react'

import { IconButton } from '../IconButton'
import { cn } from '../lib/cn'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogClose = DialogPrimitive.Close
export const DialogPortal = DialogPrimitive.Portal

export function DialogOverlay({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      className={cn(
        'fixed inset-0 z-50 bg-overlay',
        'data-[state=closed]:motion-safe:animate-fade-out data-[state=open]:motion-safe:animate-fade-in',
        className
      )}
      {...props}
    />
  )
}

export const dialogContentVariants = cva(
  [
    'fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden',
    'rounded-overlay border border-border bg-surface text-fg shadow-overlay outline-none',
    'data-[state=closed]:motion-safe:animate-zoom-out data-[state=open]:motion-safe:animate-zoom-in',
  ],
  {
    variants: {
      size: {
        sm: 'max-w-sm',
        md: 'max-w-md',
        lg: 'max-w-2xl',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
)

export interface DialogContentProps
  extends
    ComponentProps<typeof DialogPrimitive.Content>,
    VariantProps<typeof dialogContentVariants> {
  /** Shows the close button in the corner. */
  showClose?: boolean
}

/**
 * Notes the element that had focus when the dialog opened. It mounts
 * with the content, and a layout effect runs before the dialog moves
 * focus inside.
 */
function RememberFocus({
  onOpen,
}: {
  onOpen: (focused: HTMLElement | null) => void
}) {
  useLayoutEffect(() => {
    const active = document.activeElement
    onOpen(
      active instanceof HTMLElement && active !== document.body ? active : null
    )
  }, [onOpen])
  return null
}

/**
 * The dialog's box. When it closes, by Cancel, Escape, the close button
 * or the end of an action, focus goes back to the element that had it
 * when the dialog opened.
 *
 * Radix gives focus back only to a `DialogTrigger`, and this kit's
 * dialogs usually open from state: a form that needs a step-up code, a
 * button that asks to confirm. Without this, focus fell to the page and
 * a keyboard user started again from the top. An `onCloseAutoFocus` of
 * the caller runs first, and can send focus elsewhere by calling
 * `event.preventDefault()` and focusing it. An element that is gone by
 * then, or disabled, cannot take focus: move it on purpose with
 * useFocusAfter.
 */
export function DialogContent({
  className,
  size,
  showClose = true,
  children,
  onCloseAutoFocus,
  ...props
}: DialogContentProps) {
  const returnTo = useRef<HTMLElement | null>(null)
  const rememberFocus = useCallback((focused: HTMLElement | null) => {
    returnTo.current = focused
  }, [])
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        className={cn(dialogContentVariants({ size }), className)}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event)
          const target = returnTo.current
          returnTo.current = null
          if (event.defaultPrevented || !target?.isConnected) return
          event.preventDefault()
          target.focus()
        }}
        {...props}
      >
        <RememberFocus onOpen={rememberFocus} />
        {children}
        {showClose && (
          <DialogPrimitive.Close asChild>
            <IconButton
              aria-label="Close"
              size="sm"
              className="absolute top-4 right-4 text-fg-muted"
            >
              <X />
            </IconButton>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

export function DialogHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex flex-col gap-1.5 px-6 pt-6 pr-14', className)}
      {...props}
    />
  )
}

export function DialogTitle({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn('text-h4 text-fg', className)}
      {...props}
    />
  )
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn('text-body-sm text-fg-muted', className)}
      {...props}
    />
  )
}

/** The scrollable middle of the dialog. */
export function DialogBody({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex-1 overflow-y-auto px-6 py-4', className)}
      {...props}
    />
  )
}

export function DialogFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'flex flex-col-reverse gap-2 px-6 pb-6 sm:flex-row sm:justify-end',
        className
      )}
      {...props}
    />
  )
}
