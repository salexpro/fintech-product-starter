import { notFound } from 'next/navigation'

import { GET as readRecord } from '~app/api/ops/v1/conversions/[conversionId]/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { ConversionDetail } from '~components/ops/conversions/ConversionDetail'
import { OpsData } from '~components/ops/OpsData'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Conversion',
  path: '/ops/conversions',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function ConversionPage({
  params,
}: {
  params: Promise<{ conversionId: string }>
}) {
  const { conversionId } = await params
  if (!UUID.test(conversionId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:orders:read')) {
    return <AreaNotice kind="no_permission" />
  }
  return (
    <OpsData
      seeds={[
        asks(readRecord, '/api/ops/v1/conversions/{conversionId}', {
          params: { path: { conversionId } },
        }),
      ]}
    >
      <ConversionDetail conversionId={conversionId} />
    </OpsData>
  )
}
