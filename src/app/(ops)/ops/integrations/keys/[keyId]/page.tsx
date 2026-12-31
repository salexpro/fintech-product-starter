import { notFound } from 'next/navigation'

import { GET as readRecord } from '~app/api/ops/v1/api-keys/[keyId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { ApiKeyDetail } from '~components/ops/integrations/ApiKeyDetail'
import { OpsData } from '~components/ops/OpsData'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'API key',
  path: '/ops/integrations',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function Page({
  params,
}: {
  params: Promise<{ keyId: string }>
}) {
  const { keyId } = await params
  if (!UUID.test(keyId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:integrations:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/api-keys/{keyId}', {
          params: { path: { keyId } },
        }),
      ]}
    >
      <ApiKeyDetail keyId={keyId} />
    </OpsData>
  )
}
