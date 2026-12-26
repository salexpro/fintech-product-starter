import { HydrationBoundary } from '@tanstack/react-query'
import { notFound } from 'next/navigation'
import { z } from 'zod'

import { PageHeader } from '~components/app/PageHeader'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { TransferStatusView } from '~components/transfers/TransferStatusView'
import { formatMoney } from '~domain/money/format'
import { withinWords } from '~domain/transfers/arrival'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { answered, seededState } from '~server/pages/seed'
import { transferDetail } from '~server/transfers'
import { usualSeconds } from '~server/transfers/arrival'

export const metadata = getMeta({
  title: 'Transfer',
  path: '/app/transfers',
  noIndex: true,
})

const transferIdSchema = z.uuid()

const capitalised = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1)

const BACK = { href: '/app/transfers', label: 'Transfers' }

export default async function TransferPage({
  params,
}: PageProps<'/app/transfers/[transferId]'>) {
  const { transferId } = await params
  // An id the API would refuse anyway: answer here, without a request
  if (!transferIdSchema.safeParse(transferId).success) notFound()

  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const customer = await getPageCustomer(access.session.user.id)
  if (!customer) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader back={BACK} title="Transfer" />
        <NoCustomerAccount />
      </div>
    )
  }

  const detail = await transferDetail(getDb(), customer.id, transferId)
  // Without one, the view asks the API and says what it answers
  const state = await seededState([
    detail &&
      answered(
        '/api/v1/transfers/{transferId}',
        { params: { path: { transferId } } },
        {
          transfer: detail.view,
          timeline: detail.timeline,
          waitsUntil: detail.waitsUntil?.toISOString() ?? null,
        }
      ),
  ])
  const transfer = detail?.transfer
  const seconds = transfer ? usualSeconds(transfer.rail) : null

  return (
    <HydrationBoundary state={state}>
      <div className="flex flex-col gap-6">
        <PageHeader
          back={BACK}
          // What it is and how much: neither ever changes
          title={
            transfer
              ? `${transfer.kind === 'deposit' ? 'Deposit' : 'Withdrawal'} of ${formatMoney(transfer.amount, transfer.asset)}`
              : 'Transfer'
          }
        />
        <TransferStatusView
          transferId={transferId}
          usual={
            seconds === null
              ? null
              : { seconds, words: capitalised(withinWords(seconds)) }
          }
        />
      </div>
    </HydrationBoundary>
  )
}
