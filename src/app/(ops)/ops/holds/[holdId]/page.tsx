import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { HoldDetail } from '~components/ops/holds/HoldDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Hold',
  path: '/ops/holds',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function HoldPage({
  params,
}: {
  params: Promise<{ holdId: string }>
}) {
  const { holdId } = await params
  if (!UUID.test(holdId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:holds:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return <HoldDetail holdId={holdId} />
}
