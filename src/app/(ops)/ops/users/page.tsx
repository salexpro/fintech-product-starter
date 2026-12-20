import { Card, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { UsersTable } from '~components/ops/UsersTable'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Users',
  path: '/ops/users',
  noIndex: true,
})

export default async function UsersPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading users is another
  if (!access.permissions.includes('ops:users:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canAssign = access.permissions.includes('ops:roles:assign')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Users
        </Typography>
        <Typography tone="muted">
          {canAssign
            ? 'Everyone who can sign in, and the roles each one holds. Changing roles asks for your authenticator code, and every change is written to the audit log.'
            : 'Everyone who can sign in, and the roles each one holds. Your roles can read this list and cannot change it.'}
        </Typography>
        <Typography tone="muted">
          Removing the customer role takes away the person&apos;s access to
          their account, but not their money.
        </Typography>
      </div>
      <Card padding="none" className="overflow-hidden">
        <UsersTable />
      </Card>
    </div>
  )
}
