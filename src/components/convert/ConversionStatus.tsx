'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, type RefObject } from 'react'

import {
  AmountDisplay,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  Timeline,
  useFocusAfter,
  type StatusPillStatus,
  type TimelineStep,
} from '@acme/ui'
import { stepTime } from '~components/app/When'
import { balancesQueryKey } from '~components/balances/balances-query'
import { portfolioQueryKey } from '~components/balances/portfolio-queries'
import {
  CONVERSION_DISPLAY_LABELS,
  isConversionFinal,
  type ConversionDisplayState,
} from '~domain/conversions/conversion'
import { StaleNotice } from '~components/trade/StaleNotice'
import { useEndsHere } from '~components/app/use-ends-here'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { conversionQueryOptions, conversionsListQueryKey } from './queries'
import type { ApiConversion, ApiTimelineEntry } from './types'

const PILL_OF: Record<ConversionDisplayState, StatusPillStatus> = {
  in_progress: 'processing',
  confirmed: 'settled',
  failed: 'failed',
}

export function conversionPill(state: ConversionDisplayState) {
  return { status: PILL_OF[state], label: CONVERSION_DISPLAY_LABELS[state] }
}

export function conversionTitle(conversion: Pick<ApiConversion, 'direction'>) {
  return conversion.direction === 'mint'
    ? 'Dollars to ACUSD'
    : 'ACUSD to dollars'
}

/** The steps for the Timeline: what happened, and what is still to come. */
export function conversionSteps(
  conversion: Pick<ApiConversion, 'state'>,
  timeline: readonly ApiTimelineEntry[]
): TimelineStep[] {
  const steps: TimelineStep[] = timeline.map((entry) => ({
    id: entry.id,
    title: entry.title,
    description: entry.description,
    at: entry.at,
    tone: entry.tone,
  }))
  if (conversion.state === 'locked') {
    steps.push({
      id: 'upcoming-submitted',
      title: 'Sent to the issuer',
      tone: 'upcoming',
    })
  }
  if (!isConversionFinal(conversion.state)) {
    steps.push({ id: 'upcoming-confirmed', title: 'Done', tone: 'upcoming' })
  }
  return steps
}

export function ConversionSummary({
  conversion,
  timeline,
  headingRef,
}: {
  conversion: ApiConversion
  timeline: ApiTimelineEntry[]
  /** Takes focus with tabIndex -1, after the conversion was just made. */
  headingRef?: RefObject<HTMLHeadingElement | null>
}) {
  const pill = conversionPill(conversion.displayState)
  const mint = conversion.direction === 'mint'
  const given = mint ? (
    <AmountDisplay value={conversion.usdAmount} symbol="$" />
  ) : (
    <AmountDisplay
      value={conversion.acusdAmount}
      currency="ACUSD"
      minDecimals={2}
    />
  )
  const got = mint ? (
    <AmountDisplay
      value={conversion.acusdAmount}
      currency="ACUSD"
      minDecimals={2}
    />
  ) : (
    <AmountDisplay value={conversion.usdAmount} symbol="$" />
  )
  return (
    <Card padding="none" className="gap-4 p-4 sm:p-6">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle
            as="h2"
            ref={headingRef}
            tabIndex={-1}
            className="outline-none"
          >
            {conversionTitle(conversion)}
          </CardTitle>
          <StatusPill status={pill.status} label={pill.label} />
        </div>
        <CardDescription>
          {conversion.displayState === 'in_progress'
            ? 'In progress. This page updates by itself.'
            : conversion.displayState === 'confirmed'
              ? 'Done.'
              : `${conversion.reason ?? 'It did not go through.'} Everything that was set aside is back in your balance.`}
        </CardDescription>
      </CardHeader>
      {/* Amounts in the tense of the conversion: a failed one got nothing */}
      <InfoList>
        {conversion.displayState === 'failed' ? (
          <InfoRow label="Asked to convert" numeric value={given} />
        ) : conversion.displayState === 'confirmed' ? (
          <>
            <InfoRow label="You gave" numeric value={given} />
            <InfoRow label="You got" numeric emphasis value={got} />
          </>
        ) : (
          <>
            <InfoRow label="You give" numeric value={given} />
            <InfoRow label="You get" numeric emphasis value={got} />
          </>
        )}
      </InfoList>
      <div className="mt-6">
        <Timeline
          steps={conversionSteps(conversion, timeline)}
          formatTime={stepTime}
        />
      </div>
    </Card>
  )
}

/**
 * One conversion, asked for again until it is final. When it ends the
 * balances are loaded again, because the ledger has moved.
 */
export function ConversionStatus({
  conversionId,
  focusOnLoad = false,
}: {
  conversionId: string
  /**
   * Move focus to it once it has loaded: it was just made, and the form
   * that made it no longer has a control to keep focus on.
   */
  focusOnLoad?: boolean
}) {
  const queryClient = useQueryClient()
  const conversion = useQuery(conversionQueryOptions(conversionId))
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfter = useFocusAfter()
  useEffect(() => {
    if (focusOnLoad) focusAfter(heading)
  }, [focusOnLoad, focusAfter])
  const state = conversion.data?.conversion.state
  const final = state !== undefined && isConversionFinal(state)

  useEndsHere(state && isConversionFinal(state))
  const refreshed = useRef<string | null>(null)
  useEffect(() => {
    if (!final || refreshed.current === conversionId) return
    refreshed.current = conversionId
    void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
    void queryClient.invalidateQueries({ queryKey: portfolioQueryKey })
    void queryClient.invalidateQueries({ queryKey: conversionsListQueryKey })
  }, [final, conversionId, queryClient])

  return (
    <ContentState
      status={
        conversion.isPending
          ? 'loading'
          : showsLoadError(conversion)
            ? 'error'
            : 'ready'
      }
      minHeight="10rem"
      loadingLabel="Loading the conversion"
      loading={<Skeleton className="h-40 w-full" />}
      error={{
        title: 'The conversion did not load',
        description: errorMessage(conversion.error, 'Try again in a moment.'),
        onRetry: () => void conversion.refetch(),
      }}
    >
      <StaleNotice show={conversion.isError && conversion.data !== undefined} />
      {conversion.data && (
        <ConversionSummary {...conversion.data} headingRef={heading} />
      )}
    </ContentState>
  )
}
