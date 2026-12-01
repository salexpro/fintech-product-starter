'use client'

import { useQuery } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import {
  AmountDisplay,
  Card,
  CardHeader,
  CardTitle,
  StatusPill,
} from '@acme/ui'

import {
  ConversionStatus,
  conversionPill,
  conversionTitle,
} from './ConversionStatus'
import { ConvertForm } from './ConvertForm'
import { recentConversionsQueryOptions } from './queries'

const when = (iso: string) =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso))

/** The latest conversions. Picking one shows it above. */
function RecentConversions({
  selected,
  onSelect,
}: {
  selected: string | null
  onSelect: (conversionId: string) => void
}) {
  const recent = useQuery(recentConversionsQueryOptions)
  const rows = recent.data?.conversions ?? []
  if (rows.length === 0) return null

  return (
    <Card padding="none" className="overflow-hidden">
      <CardHeader className="p-6 pb-4">
        <CardTitle as="h2">Recent conversions</CardTitle>
      </CardHeader>
      <ul>
        {rows.map((conversion) => {
          const pill = conversionPill(conversion.displayState)
          return (
            <li key={conversion.id} className="border-t border-border">
              <button
                type="button"
                aria-current={conversion.id === selected || undefined}
                onClick={() => onSelect(conversion.id)}
                className="flex w-full items-center gap-4 px-6 py-3 text-left outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring aria-[current]:bg-surface-muted"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-body-sm font-medium text-fg">
                    {conversionTitle(conversion)}
                  </span>
                  <span className="text-caption text-fg-subtle">
                    {when(conversion.createdAt)}
                  </span>
                </span>
                <AmountDisplay
                  value={conversion.usdAmount}
                  symbol="$"
                  className="text-body-sm text-fg-muted"
                />
                <StatusPill status={pill.status} label={pill.label} />
              </button>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

/**
 * The convert page: the form, the conversion just made or picked, with
 * its waiting state and timeline, and the latest ones. The conversion
 * on show is in the address, so a reload keeps it.
 */
export function ConvertPanel({
  initialConversionId,
}: {
  initialConversionId: string | null
}) {
  const router = useRouter()
  const [selected, setSelected] = useState(initialConversionId)
  // The one just made from the form takes focus once it has loaded
  const [made, setMade] = useState<string | null>(null)

  const select = (conversionId: string) => {
    setSelected(conversionId)
    router.replace(`/app/convert?conversion=${conversionId}`, { scroll: false })
  }

  return (
    <div className="flex flex-col gap-4">
      <ConvertForm
        onCreated={(conversion) => {
          setMade(conversion.id)
          select(conversion.id)
        }}
      />
      {selected && (
        <ConversionStatus
          key={selected}
          conversionId={selected}
          focusOnLoad={selected === made}
        />
      )}
      <RecentConversions selected={selected} onSelect={select} />
    </div>
  )
}
