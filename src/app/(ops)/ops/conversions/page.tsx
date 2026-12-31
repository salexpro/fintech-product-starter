import { GET as readList } from '~app/api/ops/v1/conversions/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { ConversionsList } from '~components/ops/conversions/ConversionsList'
import { ListPage } from '~components/ops/ListPage'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Conversions',
  path: '/ops/conversions',
  noIndex: true,
})

export default async function ConversionsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Conversions are read with the orders permission: one area
  if (!access.permissions.includes('ops:orders:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canPoll = access.permissions.includes('ops:orders:resolve')

  return (
    <ListPage
      // What the list asks for without a filter, which is how it opens
      seeds={[
        asks(readList, '/api/ops/v1/conversions', {
          params: { query: { view: 'stuck' } },
        }),
      ]}
      title="Conversions"
      about={
        canPoll
          ? 'Dollars to ACUSD and back. A stuck one has had no answer of the issuer for a day, and can be asked about again from its page.'
          : 'Dollars to ACUSD and back, and the ones that are stuck. Your role can read them and cannot act on them.'
      }
    >
      <ConversionsList />
    </ListPage>
  )
}
