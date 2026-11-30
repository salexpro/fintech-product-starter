import { notFound } from 'next/navigation'
import { z } from 'zod'

import {
  NoCustomerAccount,
  TransferPageHeader,
} from '~components/transfers/TransferPageParts'
import { TransferStatusView } from '~components/transfers/TransferStatusView'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Transfer',
  path: '/app/transfers',
  noIndex: true,
})

const transferIdSchema = z.uuid()

export default async function TransferPage({
  params,
}: PageProps<'/app/transfers/[transferId]'>) {
  const { transferId } = await params
  // An id the API would refuse anyway: answer here, without a request
  if (!transferIdSchema.safeParse(transferId).success) notFound()

  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const customer = await getPageCustomer(access.session.user.id)

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <TransferPageHeader
        title="Transfer"
        description="Where your money is. This page updates by itself while the transfer is under way."
      />
      {customer ? (
        <TransferStatusView transferId={transferId} />
      ) : (
        <NoCustomerAccount />
      )}
    </div>
  )
}
