import { OpsPlaceholder } from '~components/ops/OpsPlaceholder'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Ledger',
  path: '/ops/ledger',
  noIndex: true,
})

// A placeholder until this screen is built. Replace the whole page.
export default function LedgerPage() {
  return <OpsPlaceholder title="Ledger" permission="ops:ledger:read" />
}
