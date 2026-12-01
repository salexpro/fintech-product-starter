import { OpsPlaceholder } from '~components/ops/OpsPlaceholder'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Conversions',
  path: '/ops/conversions',
  noIndex: true,
})

// A placeholder until this screen is built. Replace the whole page.
export default function ConversionsPage() {
  return <OpsPlaceholder title="Conversions" permission="ops:orders:read" />
}
