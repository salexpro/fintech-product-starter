import { notFound } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { CustomerDetail } from '~components/ops/customers/CustomerDetail'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Customer',
  path: '/ops/customers',
  noIndex: true,
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function CustomerPage({
  params,
}: {
  params: Promise<{ customerId: string }>
}) {
  const { customerId } = await params
  if (!UUID.test(customerId)) notFound()
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:customers:read')) {
    return <AreaNotice kind="no_permission" />
  }
  // Its data does not come with the page. The API writes down who looked at a
  // customer, and a page is also drawn for somebody who only stops at a link
  // to it (AppLink). So it is asked for once the page is really open.
  return <CustomerDetail customerId={customerId} />
}
