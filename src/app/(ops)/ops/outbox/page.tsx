import { OpsPlaceholder } from '~components/ops/OpsPlaceholder'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Outbox',
  path: '/ops/outbox',
  noIndex: true,
})

// A placeholder until this screen is built. Replace the whole page.
export default function OutboxPage() {
  return <OpsPlaceholder title="Outbox" permission="ops:outbox:read" />
}
