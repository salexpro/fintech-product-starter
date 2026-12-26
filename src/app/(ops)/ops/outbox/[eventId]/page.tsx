import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { OutboxEventDetail } from '~components/ops/outbox/OutboxEventDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Outbox event',
  path: '/ops/outbox',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function OutboxEventPage({
  params,
}: {
  params: Promise<{ eventId: string }>
}) {
  const { eventId } = await params
  if (!UUID.test(eventId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:outbox:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return <OutboxEventDetail eventId={eventId.toLowerCase()} />
}
