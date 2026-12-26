import type { ReactNode } from 'react'

import { Card, cn, Skeleton } from '@acme/ui'

import { Columns } from './Columns'

/** A card with nothing in it yet, as tall as its first look will be. */
const Blank = ({ className }: { className: string }) => (
  <Card padding="none" className={cn('gap-3 p-5 sm:p-6', className)}>
    <Skeleton className="h-5 w-24" />
    <Skeleton className="h-9 w-48" />
    <Skeleton className="mt-3 w-full flex-1" />
  </Card>
)

/** The title of a page where PageHeader will have it, and its cards. */
function Frame({ back, children }: { back?: boolean; children: ReactNode }) {
  return (
    <div aria-busy className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading the page
      </span>
      <div className="flex flex-col gap-3">
        {back && <Skeleton className="h-5 w-24" />}
        <Skeleton className="my-1 h-8 w-48" />
      </div>
      {children}
    </div>
  )
}

/**
 * A page while it is on its way: blocks where its title and its cards will
 * be, so nothing jumps when they come.
 */
export function PageSkeleton() {
  return (
    <Frame>
      <Blank className="h-96" />
    </Frame>
  )
}

/** The same for a page in two columns. */
export function ColumnsSkeleton({
  back = true,
  className,
}: {
  /** Whether the way back stands above its title. */
  back?: boolean
  /** The columns, for a page that has them in another width. */
  className?: string
}) {
  return (
    <Frame back={back}>
      <Columns
        aside={<Blank className="h-80 max-lg:hidden" />}
        className={className}
      >
        <Blank className="h-96" />
      </Columns>
    </Frame>
  )
}
