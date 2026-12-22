import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { ApprovalDetail } from '~components/ops/approvals/ApprovalDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Approval request',
  path: '/ops/approvals',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function ApprovalPage({
  params,
}: {
  params: Promise<{ approvalId: string }>
}) {
  const { approvalId } = await params
  if (!UUID.test(approvalId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:approvals:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return <ApprovalDetail approvalId={approvalId} />
}
