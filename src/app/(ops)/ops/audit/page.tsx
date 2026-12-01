import { OpsPlaceholder } from '~components/ops/OpsPlaceholder'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Audit log',
  path: '/ops/audit',
  noIndex: true,
})

// A placeholder until this screen is built. Replace the whole page.
export default function AuditLogPage() {
  return <OpsPlaceholder title="Audit log" permission="ops:audit:read" />
}
