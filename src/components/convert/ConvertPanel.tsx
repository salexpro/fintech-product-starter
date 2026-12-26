'use client'

import { useQuery } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { useState, type ReactNode } from 'react'

import { AmountDisplay, Card, CardTitle } from '@acme/ui'
import { CompactRow } from '~components/activity/CompactRow'
import { MovementIcon } from '~components/activity/MovementIcon'
import { Columns } from '~components/app/Columns'

import {
  ConversionStatus,
  conversionPill,
  conversionTitle,
} from './ConversionStatus'
import { ConvertForm } from './ConvertForm'
import { recentConversionsQueryOptions } from './queries'

const hrefOf = (conversionId: string) =>
  `/app/convert?conversion=${conversionId}`

/** The latest conversions. Each leads to this page with it on show. */
function RecentConversions() {
  const recent = useQuery(recentConversionsQueryOptions)
  const rows = recent.data?.conversions ?? []
  if (rows.length === 0) return null

  return (
    <Card padding="none" className="overflow-hidden">
      <CardTitle as="h2" className="px-5 pt-5 pb-3 sm:px-6">
        Latest conversions
      </CardTitle>
      <ul>
        {rows.map((conversion) => (
          <li key={conversion.id}>
            <CompactRow
              href={hrefOf(conversion.id)}
              icon={<MovementIcon direction="swap" />}
              title={conversionTitle(conversion)}
              detail="Conversion"
              at={conversion.createdAt}
              amount={<AmountDisplay value={conversion.usdAmount} symbol="$" />}
              standing={
                conversion.displayState === 'confirmed'
                  ? null
                  : conversionPill(conversion.displayState)
              }
            />
          </li>
        ))}
      </ul>
    </Card>
  )
}

/**
 * The convert page: the form, and beside it what will happen, or once
 * there is a conversion what is happening to it. The conversion on show
 * is in the address, so a reload keeps it.
 */
export function ConvertPanel({
  conversionId,
  notice,
  next,
}: {
  /** The one in the address, or null. */
  conversionId: string | null
  /** Above the form: why it is closed, for a customer it is closed to. */
  notice?: ReactNode
  /** What happens once the form is sent, while none is on show. */
  next: ReactNode
}) {
  const router = useRouter()
  // The one just made from the form, until the address has it. It takes
  // the focus once it has loaded.
  const [made, setMade] = useState<{ id: string; before: string | null }>()
  const selected = made && made.before === conversionId ? made.id : conversionId

  return (
    <Columns
      aside={
        <>
          {selected ? (
            <ConversionStatus
              key={selected}
              conversionId={selected}
              focusOnLoad={selected === made?.id}
            />
          ) : (
            next
          )}
          <RecentConversions />
        </>
      }
    >
      {notice}
      <ConvertForm
        onCreated={(conversion) => {
          setMade({ id: conversion.id, before: conversionId })
          router.replace(hrefOf(conversion.id), { scroll: false })
        }}
      />
    </Columns>
  )
}
