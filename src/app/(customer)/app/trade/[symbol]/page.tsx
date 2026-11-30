import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { OrderForm } from '~components/trade/OrderForm'
import { QuoteCard } from '~components/trade/QuoteCard'
import { isInstrumentSymbol } from '~domain/market/walk'
import { INSTRUMENTS } from '~domain/money/assets'
import { getMeta } from '~lib/metadata'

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
      <QuoteCard symbol={symbol} />
      <OrderForm symbol={symbol} />
    </div>
  )
}
