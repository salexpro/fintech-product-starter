'use client'

import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { useRef, useState, type ReactNode } from 'react'

import { AmountDisplay, Button, Card, CardTitle, useFocusAfter } from '@acme/ui'
import { CompactRow } from '~components/activity/CompactRow'
import { MovementIcon } from '~components/activity/MovementIcon'
import { Columns } from '~components/app/Columns'
import { StaleNotice } from '~components/trade/StaleNotice'

import {
  ConversionStatus,
  conversionPill,
  conversionTitle,
} from './ConversionStatus'
import { ConvertForm } from './ConvertForm'
import {
  conversionsListQueryOptions,
  firstConversionsQueryOptions,
  type ConversionsPage,
} from './queries'

const hrefOf = (conversionId: string) =>
  `/app/convert?conversion=${conversionId}`

/** The latest conversions. Each leads to this page with it on show. */
function RecentConversions() {
  const queryClient = useQueryClient()
  const list = useInfiniteQuery({
    ...conversionsListQueryOptions,
    initialData: () => {
      const first = queryClient.getQueryData<ConversionsPage>(
        firstConversionsQueryOptions.queryKey
      )
      return first && { pages: [first], pageParams: [null] }
    },
    initialDataUpdatedAt: () =>
      queryClient.getQueryState(firstConversionsQueryOptions.queryKey)
        ?.dataUpdatedAt,
  })
  const rows = list.data?.pages.flatMap((page) => page.conversions) ?? []
  const shown = useRef<HTMLUListElement>(null)
  const focusAfter = useFocusAfter()
  if (rows.length === 0) return null

  // On the last page Show more goes away: focus the first line it added
  const showMore = () => {
    const known = rows.length
    void list.fetchNextPage().then((result) => {
      if (result.hasNextPage) return
      focusAfter(() => shown.current?.querySelectorAll('a')[known] ?? null)
    })
  }

  return (
    <Card padding="none" className="overflow-hidden">
      <CardTitle as="h2" className="px-4 py-4 sm:px-6">
        Latest conversions
      </CardTitle>
      <ul ref={shown}>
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
      {list.isError && (
        <div className="border-t border-border px-4 py-3 sm:px-6">
          <StaleNotice show />
        </div>
      )}
      {list.hasNextPage && (
        <div className="border-t border-border p-3">
          <Button
            variant="ghost"
            fullWidth
            loading={list.isFetchingNextPage}
            onClick={showMore}
          >
            Show more
          </Button>
        </div>
      )}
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
        selected ? (
          <ConversionStatus
            key={selected}
            conversionId={selected}
            focusOnLoad={selected === made?.id}
          />
        ) : (
          next
        )
      }
      below={<RecentConversions />}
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
