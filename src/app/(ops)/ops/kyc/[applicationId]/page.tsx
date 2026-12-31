import { notFound } from 'next/navigation'
import { z } from 'zod'

import { GET as readRecord } from '~app/api/ops/v1/kyc/applications/[applicationId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { KycDetail } from '~components/ops/kyc/KycDetail'
import { OpsData } from '~components/ops/OpsData'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Identity review',
  path: '/ops/kyc',
  noIndex: true,
})

export default async function IdentityReviewPage({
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
  if (!access.permissions.includes('ops:kyc:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/kyc/applications/{applicationId}', {
          params: { path: { applicationId } },
        }),
      ]}
    >
      <KycDetail applicationId={applicationId} />
    </OpsData>
  )
}
