import { Card, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { AuditList } from '~components/ops/audit/AuditList'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Audit log',
  path: '/ops/audit',
  noIndex: true,
})

export default async function AuditPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading the log is another
  if (!access.permissions.includes('ops:audit:read')) {
    return <AreaNotice kind="no_permission" />
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Audit log
        </Typography>
        <Typography tone="muted">
          Who did what, to which record, and when: customers, staff and the
          system itself. The log cannot be changed. Each row shows only the
          plain fields that are safe to show.
        </Typography>
      </div>
      <Card padding="none" className="overflow-hidden">
        <AuditList />
      </Card>
    </div>
  )
}
