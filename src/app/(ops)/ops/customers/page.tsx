import { AreaNotice } from '~components/app/AreaNotice'
import { CustomersList } from '~components/ops/customers/CustomersList'
import { ListPage } from '~components/ops/ListPage'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Customers',
  path: '/ops/customers',
  noIndex: true,
})

export default async function CustomersPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading customers is another
  if (!access.permissions.includes('ops:customers:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canFreeze = access.permissions.includes('ops:customers:freeze')

  return (
    <ListPage
      title="Customers"
      about={
        canFreeze
          ? 'Everybody with an account. Open one to see their money and what is on its way, and to freeze the account.'
          : 'Everybody with an account. Your role can open one to see their money and what is on its way, and cannot freeze it.'
      }
    >
      <CustomersList />
    </ListPage>
  )
}
