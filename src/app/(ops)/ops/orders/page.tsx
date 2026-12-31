import { GET as readList } from '~app/api/ops/v1/orders/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { OrdersList } from '~components/ops/orders/OrdersList'
import { ListPage } from '~components/ops/ListPage'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

export const metadata = getMeta({
  title: 'Orders',
  path: '/ops/orders',
  noIndex: true,
})

export default async function OrdersPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading orders is another
  if (!access.permissions.includes('ops:orders:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canEnd = access.permissions.includes('ops:orders:resolve')

  return (
    <ListPage
      // What the list asks for without a filter, which is how it opens
      seeds={[
        asks(readList, '/api/ops/v1/orders', {
          params: { query: { view: 'stuck' } },
        }),
      ]}
      title="Orders"
      about={
        canEnd
          ? 'Share orders. A stuck one is still open at the broker two days after it was placed, and can be cancelled there from its page.'
          : 'Share orders, and the ones that are stuck. Your role can read them and cannot end them.'
      }
    >
      <OrdersList />
    </ListPage>
  )
}
