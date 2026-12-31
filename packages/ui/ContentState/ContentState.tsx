'use client'

import type { CSSProperties, ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'

import { Button } from '../Button'
import { EmptyState } from '../EmptyState'
import { cn } from '../lib/cn'
import { useKeptHeight } from '../lib/kept-height'
import { LoadingSpinner } from '../LoadingSpinner'

export type ContentStateStatus = 'loading' | 'empty' | 'error' | 'ready'

export interface ContentStateProps {
  status: ContentStateStatus
  /**
   * Smallest height, so the layout does not jump when data arrives. Match
   * it to the content you expect. While content loads again, the height it
   * had before holds instead.
   */
  minHeight?: CSSProperties['minHeight']
  /** Placeholder while loading, usually Skeletons shaped like the content. */
  loading?: ReactNode
  loadingLabel?: string
  empty?: {
    title: ReactNode
    description?: ReactNode
    icon?: ReactNode | null
    action?: ReactNode
  }
  error?: {
    title?: ReactNode
    description?: ReactNode
    onRetry?: () => void
    retryLabel?: string
  }
  className?: string
  /** The content, shown when status is ready. */
  children?: ReactNode
}

/**
 * One container for the four states of loaded content: loading, empty,
 * error and ready. It keeps its height from one to the next, so the page
 * does not shift as the state changes.
 */
export function ContentState({
  status,
  minHeight = '12rem',
  loading,
  loadingLabel = 'Loading',
  empty,
  error,
  className,
  children,
}: ContentStateProps) {
  const box = useKeptHeight(status === 'loading', minHeight)
  const centred = 'flex flex-col items-center justify-center'

  let body: ReactNode
  if (status === 'loading') {
    body = loading ? (
      <>
        {loading}
        <span className="sr-only">{loadingLabel}</span>
      </>
    ) : (
      <div className={cn(centred, 'flex-1 animate-appear-late text-fg-subtle')}>
        <LoadingSpinner label={null} />
        <span className="sr-only">{loadingLabel}</span>
      </div>
    )
  } else if (status === 'error') {
    body = (
      <EmptyState
        role="alert"
        className="flex-1"
        icon={<CircleAlert className="text-danger-100" />}
        title={error?.title ?? 'This did not load'}
        description={
          error?.description ?? 'Check your connection and try again.'
        }
        action={
          error?.onRetry && (
            <Button size="sm" variant="outline" onClick={error.onRetry}>
              {error.retryLabel ?? 'Try again'}
            </Button>
          )
        }
      />
    )
  } else if (status === 'empty') {
    body = (
      <EmptyState
        className="flex-1"
        title={empty?.title ?? 'Nothing here yet'}
        description={empty?.description}
        icon={empty?.icon}
        action={empty?.action}
      />
    )
  } else {
    body = children
  }

  return (
    <div
      ref={box}
      data-status={status}
      aria-busy={status === 'loading' || undefined}
      aria-live={status === 'loading' ? 'polite' : undefined}
      className={cn('flex flex-col', className)}
      style={{ minHeight }}
    >
      {body}
    </div>
  )
}
