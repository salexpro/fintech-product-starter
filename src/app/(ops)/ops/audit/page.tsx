import { AreaNotice } from '~components/app/AreaNotice'
import { ListPage } from '~components/ops/ListPage'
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
    <ListPage
      title="Audit log"
      about="Who did what, to which record, and when: customers, staff and the system. Nobody can change it."
    >
      <AuditList />
    </ListPage>
  )
}
