import { OpsPlaceholder } from '~components/ops/OpsPlaceholder'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Transfers',
  path: '/ops/transfers',
  noIndex: true,
})

// A placeholder until this screen is built. Replace the whole page.
export default function TransfersPage() {
  return <OpsPlaceholder title="Transfers" permission="ops:transfers:read" />
}
