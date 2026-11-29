'use client'

import type { ComponentProps } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

import { buttonVariants } from '../Button'
import { IconButton } from '../IconButton'
import { cn } from '../lib/cn'

export type PaginationItem = number | 'ellipsis-start' | 'ellipsis-end'

/**
 * The pages to show: always the first and last, the current page with
 * siblingCount neighbours on each side, and ellipses for the gaps.
 * getPaginationItems(6, 10) gives [1, 'ellipsis-start', 5, 6, 7,
 * 'ellipsis-end', 10].
 */
export function getPaginationItems(
  page: number,
  pageCount: number,
  siblingCount = 1
): PaginationItem[] {
  if (pageCount <= 0) return []
  const current = Math.min(Math.max(page, 1), pageCount)
  // first + last + current + siblings + two ellipses
  const slots = siblingCount * 2 + 5
  if (pageCount <= slots) {
    return Array.from({ length: pageCount }, (_, i) => i + 1)
  }

  const start = Math.max(current - siblingCount, 2)
  const end = Math.min(current + siblingCount, pageCount - 1)
  const showStartGap = start > 3
  const showEndGap = end < pageCount - 2

  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i)

  if (!showStartGap) {
    return [...range(1, slots - 2), 'ellipsis-end', pageCount]
  }
  if (!showEndGap) {
    return [1, 'ellipsis-start', ...range(pageCount - (slots - 3), pageCount)]
  }
  return [1, 'ellipsis-start', ...range(start, end), 'ellipsis-end', pageCount]
}

export interface PaginationProps extends Omit<
  ComponentProps<'nav'>,
  'onChange'
> {
  /** The current page, starting at 1. */
  page: number
  pageCount: number
  onPageChange: (page: number) => void
  siblingCount?: number
}

export function Pagination({
  page,
  pageCount,
  onPageChange,
  siblingCount = 1,
  className,
  ...props
}: PaginationProps) {
  if (pageCount <= 1) return null
  const items = getPaginationItems(page, pageCount, siblingCount)

  return (
    <nav
      aria-label="Pagination"
      className={cn('flex items-center gap-1', className)}
      {...props}
    >
      <IconButton
        aria-label="Previous page"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
      >
        <ChevronLeft />
      </IconButton>
      <ul className="flex items-center gap-1">
        {items.map((item) =>
          typeof item === 'number' ? (
            <li key={item}>
              <button
                type="button"
                aria-label={`Page ${item}`}
                aria-current={item === page ? 'page' : undefined}
                onClick={() => onPageChange(item)}
                className={cn(
                  buttonVariants({ variant: 'ghost', size: 'sm' }),
                  'min-w-8 px-2 tabular-nums',
                  item === page &&
                    'bg-brand-subtle text-brand-fg hover:bg-brand-subtle'
                )}
              >
                {item}
              </button>
            </li>
          ) : (
            <li
              key={item}
              aria-hidden
              className="grid w-8 place-items-center text-body-sm text-fg-subtle"
            >
              ...
            </li>
          )
        )}
      </ul>
      <IconButton
        aria-label="Next page"
        size="sm"
        disabled={page >= pageCount}
        onClick={() => onPageChange(page + 1)}
      >
        <ChevronRight />
      </IconButton>
    </nav>
  )
}
