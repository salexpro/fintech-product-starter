import { Suspense, type ComponentProps, type ReactNode } from 'react'

import { Card } from '@acme/ui'

import { OpsData } from './OpsData'
import { PageHeader } from './PageHeader'

/**
 * A screen of the console that is one list: its name and what it is for,
 * the list in a card with its filters on top, and below it what a visitor of
 * the demo has to know about it.
 */
export function ListPage({
  title,
  about,
  seeds,
  note,
  children,
}: {
  title: string
  about: string
  /** What the list asks the API first, read with the page. */
  seeds: ComponentProps<typeof OpsData>['seeds']
  note?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={title}>{about}</PageHeader>
      <OpsData seeds={seeds}>
        <div className="flex flex-col gap-6">
          <Card padding="none" className="overflow-hidden">
            {/* The list reads its filters from the URL */}
            <Suspense>{children}</Suspense>
          </Card>
          {note}
        </div>
      </OpsData>
    </div>
  )
}
