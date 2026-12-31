import { GET as readList } from '~app/api/ops/v1/users/route'
import { AreaNotice } from '~components/app/AreaNotice'
import { ListPage } from '~components/ops/ListPage'
import { UsersTable } from '~components/ops/UsersTable'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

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
  return (
    <ListPage
      seeds={[asks(readList, '/api/ops/v1/users')]}
      title="Users"
      about={
        access.permissions.includes('ops:roles:assign')
          ? 'Everyone who can sign in, and the roles each one holds. A change of roles asks for your code, and goes into the audit log.'
          : 'Everyone who can sign in, and the roles each one holds. Your role reads this list and cannot change it.'
      }
    >
      <UsersTable />
    </ListPage>
  )
}
