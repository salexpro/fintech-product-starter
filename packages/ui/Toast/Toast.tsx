'use client'

import type { ComponentProps } from 'react'
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react'
import { Toaster as Sonner, toast } from 'sonner'

import { buttonVariants } from '../Button'
import { cn } from '../lib/cn'
import { LoadingSpinner } from '../LoadingSpinner'

export type ToasterProps = ComponentProps<typeof Sonner>

/**
 * Renders toasts. Mount it once near the root, then call toast() from
 * anywhere. Toasts confirm what already happened on the server; they are
 * not a place to show a money movement as done before it is.
 */
export function Toaster({ toastOptions, ...props }: ToasterProps) {
  return (
    <Sonner
      position="bottom-right"
      closeButton
      icons={{
        success: <CircleCheck className="size-5 text-success-100" />,
        error: <CircleAlert className="size-5 text-danger-100" />,
        warning: <TriangleAlert className="size-5 text-warning-100" />,
        info: <Info className="size-5 text-info-100" />,
        loading: (
          <LoadingSpinner size="md" label={null} className="text-fg-subtle" />
        ),
        close: <X className="size-3.5" />,
      }}
      toastOptions={{
        ...toastOptions,
        unstyled: true,
        classNames: {
          toast:
            'relative flex w-full items-start gap-3 rounded-card border border-border bg-surface p-4 text-fg shadow-overlay sm:w-90',
          content: 'flex min-w-0 flex-1 flex-col gap-0.5',
          title: 'text-label',
          description: 'text-body-sm text-fg-muted',
          icon: 'mt-px shrink-0',
          actionButton: cn(
            buttonVariants({ variant: 'primary', size: 'sm' }),
            'self-center'
          ),
          cancelButton: cn(
            buttonVariants({ variant: 'ghost', size: 'sm' }),
            'self-center'
          ),
          closeButton:
            'absolute -top-2 -left-2 grid size-5 cursor-pointer place-items-center rounded-pill border border-border bg-surface text-fg-muted hover:text-fg',
          ...toastOptions?.classNames,
        },
      }}
      {...props}
    />
  )
}

export { toast }
