import type { ReactNode } from 'react'

import { cn } from '@acme/ui'

/**
 * A page in two columns: what the person came to do on the left, 560
 * pixels wide, and what helps with it on the right. What there was before
 * goes under a short form, so the left column does not end in a hole beside
 * the right one. On a phone it is all one column: what to do, the help, and
 * what there was before.
 */
export function Columns({
  children,
  aside,
  below,
  className,
}: {
  children: ReactNode
  aside: ReactNode
  /** Under what the person came to do, and last on a phone. */
  below?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'grid grid-cols-1 items-start gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_24.5rem]',
        // The right column is as long as both parts of the left one
        below && 'lg:grid-rows-[auto_1fr]',
        className
      )}
    >
      <div className="flex min-w-0 flex-col gap-4 sm:gap-6">{children}</div>
      <div
        className={cn(
          'flex min-w-0 flex-col gap-4 sm:gap-6',
          below && 'lg:row-span-2'
        )}
      >
        {aside}
      </div>
      {below && (
        <div className="flex min-w-0 flex-col gap-4 empty:hidden sm:gap-6">
          {below}
        </div>
      )}
    </div>
  )
}
