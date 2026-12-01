import { OpsPlaceholder } from '~components/ops/OpsPlaceholder'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Orders',
  path: '/ops/orders',
  noIndex: true,
})

// A placeholder until this screen is built. Replace the whole page.
export default function OrdersPage() {
  return <OpsPlaceholder title="Orders" permission="ops:orders:read" />
}
