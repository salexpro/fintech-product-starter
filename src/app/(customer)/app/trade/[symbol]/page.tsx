import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { OrderForm } from '~components/trade/OrderForm'
import { QuoteCard } from '~components/trade/QuoteCard'
import { isInstrumentSymbol } from '~domain/market/walk'
import { INSTRUMENTS } from '~domain/money/assets'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export async function generateMetadata({
  params,
}: PageProps<'/app/trade/[symbol]'>) {
  const { symbol } = await params
  return getMeta({
    title: isInstrumentSymbol(symbol) ? `Trade ${symbol}` : 'Trade',
    path: `/app/trade/${symbol}`,
    noIndex: true,
  })
}

export default async function InstrumentPage({
  params,
}: PageProps<'/app/trade/[symbol]'>) {
  const { symbol } = await params
  if (!isInstrumentSymbol(symbol)) notFound()
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  // Decided here, before any customer API is called: staff and people
  // without the customer role have no account to show
  const customer = await getPageCustomer(access.session.user.id)

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Button asChild variant="link" className="self-start">
          <Link href="/app/trade">
            <ArrowLeft aria-hidden />
            All shares
          </Link>
        </Button>
        <Typography variant="h2" as="h1">
          {INSTRUMENTS[symbol].name} ({symbol})
        </Typography>
      </div>
      {customer ? (
        <>
          <QuoteCard symbol={symbol} />
          <OrderForm symbol={symbol} />
        </>
      ) : (
        <NoCustomerAccount description="Trading belongs to customers, so there is nothing to show here." />
      )}
    </div>
  )
}
