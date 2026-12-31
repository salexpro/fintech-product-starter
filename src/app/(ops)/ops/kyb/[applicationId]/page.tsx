import { notFound } from 'next/navigation'
import { z } from 'zod'

import { GET as readRecord } from '~app/api/ops/v1/kyb/applications/[applicationId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { KybDetail } from '~components/ops/kyb/KybDetail'
import { OpsData } from '~components/ops/OpsData'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Business review',
  path: '/ops/kyb',
  noIndex: true,
})

export default async function BusinessReviewPage({
  params,
}: {
  params: Promise<{ applicationId: string }>
}) {
  // Checked as the API checks it, so an id it would refuse is a page
  // that does not exist, not a load error
  const applicationId = (await params).applicationId.trim().toLowerCase()
  if (!z.uuid().safeParse(applicationId).success) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:kyb:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/kyb/applications/{applicationId}', {
          params: { path: { applicationId } },
        }),
      ]}
    >
      <KybDetail applicationId={applicationId} demo={demoMode()} />
    </OpsData>
  )
}
