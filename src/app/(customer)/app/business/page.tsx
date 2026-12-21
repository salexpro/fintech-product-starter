import Link from 'next/link'

import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  Typography,
} from '@acme/ui'
import { BusinessFlow } from '~components/business/BusinessFlow'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { getMeta } from '~lib/metadata'
import { businessViewOf } from '~server/business/view'
import { getDb } from '~server/db/client'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Your business',
  path: '/app/business',
  noIndex: true,
})

export default async function BusinessPage() {
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  const { user } = access.session
  const customer = await getPageCustomer(user.id)
  const view = customer ? await businessViewOf(getDb(), customer) : null

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Your business
        </Typography>
        <Typography tone="muted">
          Money can move once we know the business and who is behind it. A
          member of our team decides every application.
        </Typography>
        {demoMode() && view?.open && view.status !== 'approved' && (
          <Typography variant="body-sm" tone="muted">
            In the demo you decide it yourself: once a reviewer has it, press
            Switch person and continue as Riley in this browser. You cannot come
            back to this customer, so approve or reject it there. A change you
            ask for could not be made.
          </Typography>
        )}
      </div>
      {view === null ? (
        <NoCustomerAccount description="Business applications are for customers." />
      ) : view.open ? (
        <BusinessFlow name={user.name} initial={view} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle as="h2">This account is for you as a person</CardTitle>
            <CardDescription>
              You applied, or were verified, as a person. A business needs an
              account of its own, with another sign-in.
            </CardDescription>
          </CardHeader>
          <Button asChild variant="outline" className="self-start">
            <Link href="/app">Go to your overview</Link>
          </Button>
        </Card>
      )}
    </div>
  )
}
