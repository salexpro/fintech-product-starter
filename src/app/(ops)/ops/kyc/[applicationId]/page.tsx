import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { KycDetail } from '~components/ops/kyc/KycDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Identity review',
  path: '/ops/kyc',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function IdentityReviewPage({
  params,
}: {
  params: Promise<{ applicationId: string }>
}) {
  const { applicationId } = await params
  if (!UUID.test(applicationId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:kyc:read')) {
    return <AreaNotice kind="forbidden" />
  }
  return <KycDetail applicationId={applicationId} />
}
