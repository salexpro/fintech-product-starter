import { HydrationBoundary } from '@tanstack/react-query'
import { z } from 'zod'

import { LATEST } from '~components/activity/latest'
import { GateNotice } from '~components/app/GateNotice'
import { NextSteps } from '~components/app/NextSteps'
import { PageHeader } from '~components/app/PageHeader'
import { ConvertPanel } from '~components/convert/ConvertPanel'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { capabilitiesOf } from '~server/eligibility'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { formState } from '~server/pages/forms'

export const metadata = getMeta({
  title: 'Convert',
  path: '/app/convert',
  noIndex: true,
})

const conversionIdSchema = z.uuid()

export default async function ConvertPage({
  searchParams,
}: PageProps<'/app/convert'>) {
  const { conversion } = await searchParams
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  // Decided here, before any customer API is called: staff and people
  // without the customer role have no account to show
  const customer = await getPageCustomer(access.session.user.id)
  if (!customer) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Convert" />
        <NoCustomerAccount description="Converting belongs to customers." />
      </div>
    )
  }
  const { data: conversionId = null } = conversionIdSchema.safeParse(conversion)
  const asked = capabilitiesOf(getDb(), access.session)
  const [state, may] = await Promise.all([
    formState(getDb(), customer.id, {
      may: asked,
      latest: LATEST,
      conversionId,
    }),
    asked,
  ])

  return (
    <HydrationBoundary state={state}>
      <div className="flex flex-col gap-6">
        <PageHeader title="Convert" />
        <ConvertPanel
          conversionId={conversionId}
          notice={<GateNotice capability={may.convert} kind={customer.kind} />}
          next={
            <NextSteps
              steps={[
                {
                  title: 'We set the amount aside',
                  description: 'It is still yours until the exchange is made.',
                },
                {
                  title: 'The issuer makes or takes back the ACUSD',
                  description: 'One dollar is one ACUSD.',
                },
                {
                  title: 'The chain confirms it',
                  description: 'You can use it from then on.',
                },
              ]}
              facts={[{ label: 'Fee', value: 'None' }]}
            />
          }
        />
      </div>
    </HydrationBoundary>
  )
}
