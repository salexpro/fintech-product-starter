'use client'

import { useQuery } from '@tanstack/react-query'
import { OctagonPause } from 'lucide-react'

import { AppLink as Link } from '~components/app/AppLink'

import { emergencyStopQueryOptions } from './outbox-query'

/**
 * The line every page of the console shows while the emergency stop is
 * on. The layout reads the switch on the server, so the first paint is
 * right. After that a query keeps it current: a change made on the
 * outbox screen shows at once, and one made elsewhere within a minute.
 */
export function EmergencyStopBanner({ initiallyOn }: { initiallyOn: boolean }) {
  const stop = useQuery({
    ...emergencyStopQueryOptions(),
    refetchInterval: 60_000,
  })
  if (!(stop.data ?? initiallyOn)) return null

  return (
    <p
      role="alert"
      className="mb-6 flex items-start gap-2 rounded-control border border-danger-100 bg-danger-10 px-4 py-3 text-body-sm text-danger-100"
    >
      <OctagonPause aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        The emergency stop is on. Background work stands still, so nothing that
        customers send moves on until it is off.{' '}
        <Link
          href="/ops/outbox"
          className="rounded-control font-medium underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Go to the outbox
        </Link>
      </span>
    </p>
  )
}
