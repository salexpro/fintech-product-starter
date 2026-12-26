import type { ReactNode } from 'react'

import { cn } from '@acme/ui'

/**
 * A page in two columns: what the person came to do on the left, 560
 * pixels wide, and what helps with it on the right. On a phone the help
 * comes after.
 */
export function Columns({
  children,
  aside,
  className,
}: {
  children: ReactNode
  aside: ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'grid grid-cols-1 items-start gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_24.5rem]',
        className
      )}
    >
      <div className="flex min-w-0 flex-col gap-4 sm:gap-6">{children}</div>
      <div className="flex min-w-0 flex-col gap-4 sm:gap-6">{aside}</div>
    </div>
  )
}
