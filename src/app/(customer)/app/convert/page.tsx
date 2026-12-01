import { z } from 'zod'

import { Typography } from '@acme/ui'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { ConvertPanel } from '~components/convert/ConvertPanel'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Convert',
  path: '/app/convert',
  noIndex: true,
})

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
  const shown = z.uuid().safeParse(conversion)

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Convert
        </Typography>
        <Typography tone="muted">
          Turn dollars into ACUSD, the stablecoin, or ACUSD back into dollars.
          One to one, with no fee.
        </Typography>
      </div>
      {customer ? (
        <ConvertPanel initialConversionId={shown.success ? shown.data : null} />
      ) : (
        <NoCustomerAccount description="Converting belongs to customers, so there is nothing to show here." />
      )}
    </div>
  )
}
