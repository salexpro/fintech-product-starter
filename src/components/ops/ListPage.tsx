import { Suspense, type ReactNode } from 'react'

import { Card, Skeleton } from '@acme/ui'

import { PageHeader } from './PageHeader'

/**
 * A screen of the console that is one list: its name and what it is for,
 * the list in a card with its filters on top, and below it what a visitor of
 * the demo has to know about it.
 */
export function ListPage({
  title,
  about,
  note,
  children,
}: {
  title: string
  about: string
  note?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={title}>{about}</PageHeader>
      <Card padding="none" className="overflow-hidden">
        {/* The list reads its filters from the URL */}
        <Suspense fallback={<Skeleton className="m-4 h-40" />}>
          {children}
        </Suspense>
      </Card>
      {note}
    </div>
  )
}

/**
 * The top of a list's card, on one line from the small breakpoint up: the
 * tabs of its views, and then its filters or a word about it. What a link
 * has narrowed it to goes below.
 */
export function Toolbar({
  tabs,
  children,
  below,
}: {
  tabs?: ReactNode
  children?: ReactNode
  below?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-border p-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:gap-3">
        {tabs && <div className="shrink-0">{tabs}</div>}
        {children && <div className="min-w-0 flex-1">{children}</div>}
      </div>
      {below}
    </div>
  )
}
