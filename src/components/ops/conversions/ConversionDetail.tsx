'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'

import {
  AmountDisplay,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  Timeline,
  Typography,
} from '@acme/ui'
import {
  amountDisplayOf,
  AuditTrailList,
  EventsList,
  formatTime,
  Id,
  PostingsList,
  Section,
  STUCK_LABELS,
} from '~components/ops/orders/record-parts'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { ConversionActions } from './ConversionActions'
import {
  CONVERSION_STATE_LABELS,
  CONVERSION_STATE_PILLS,
  customerConversionsHref,
  DIRECTION_LABELS,
  opsConversionQueryOptions,
  type OpsConversion,
} from './conversions-query'

const CUSTOMER_STATUS_LABELS = {
  active: 'Active',
  restricted: 'Restricted',
  closed: 'Closed',
} as const

/** Where the conversion stands with the sweeper, in one sentence. */
function pollingSentence(conversion: OpsConversion): string {
  if (conversion.stuck === 'polling_ended') {
    return 'The sweeper stopped asking the issuer about this conversion. It waits for a person.'
  }
  if (conversion.stuck === 'held_back') {
    return 'A dead event holds this conversion back. Requeue it from the outbox.'
  }
  if (conversion.state === 'locked') {
    return 'The issuer has not taken this conversion yet.'
  }
  if (conversion.state === 'submitted') {
    return `The sweeper asks the issuer about it until ${formatTime(conversion.pollingEndsAt)}.`
  }
  return 'This conversion has ended.'
}

function ConversionView({ conversion }: { conversion: OpsConversion }) {
  const headingId = useId()
  const link =
    'self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {/* Takes focus when an answer closes the action */}
          <Typography
            variant="h2"
            as="h1"
            id={headingId}
            tabIndex={-1}
            className="rounded-control outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {DIRECTION_LABELS[conversion.direction]},{' '}
            <AmountDisplay
              value={conversion.usdAmount}
              {...amountDisplayOf('USD')}
            />
          </Typography>
          <StatusPill
            status={CONVERSION_STATE_PILLS[conversion.state]}
            label={CONVERSION_STATE_LABELS[conversion.state]}
          />
          {conversion.stuck && (
            <StatusPill status="held" label={STUCK_LABELS[conversion.stuck]} />
          )}
        </div>
        <Typography tone="muted">{pollingSentence(conversion)}</Typography>
      </div>

      <Section title="Poll it again">
        <ConversionActions conversion={conversion} headingId={headingId} />
      </Section>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="The conversion">
          <InfoList>
            <InfoRow label="Conversion" value={<Id>{conversion.id}</Id>} />
            <InfoRow
              label="Dollars"
              numeric
              value={
                <AmountDisplay
                  value={conversion.usdAmount}
                  {...amountDisplayOf('USD')}
                />
              }
            />
            <InfoRow
              label="ACUSD"
              numeric
              value={
                <AmountDisplay
                  value={conversion.acusdAmount}
                  {...amountDisplayOf('ACUSD')}
                />
              }
            />
            <InfoRow
              label="Requested"
              value={formatTime(conversion.createdAt)}
            />
            {conversion.reasonCode && (
              <InfoRow
                label="Reason"
                value={<Id>{conversion.reasonCode}</Id>}
              />
            )}
          </InfoList>
        </Section>

        <Section title="The issuer">
          <InfoList>
            <InfoRow
              label="Issuer reference"
              value={
                conversion.issuerReference ? (
                  <Id>{conversion.issuerReference}</Id>
                ) : (
                  'None yet'
                )
              }
            />
            <InfoRow label="Times asked" numeric value={conversion.attempt} />
            <InfoRow
              label="Next ask"
              value={formatTime(conversion.nextAttemptAt)}
            />
            <InfoRow
              label="Polling since"
              value={formatTime(conversion.pollingSince)}
            />
            <InfoRow
              label="Polling stops"
              value={formatTime(conversion.pollingEndsAt)}
            />
          </InfoList>
        </Section>

        <Section title="Customer">
          <InfoList>
            <InfoRow
              label="Name"
              value={
                <span className="[overflow-wrap:anywhere]">
                  {conversion.customer.name ?? 'Unknown'}
                </span>
              }
            />
            <InfoRow
              label="Email"
              value={
                <span className="[overflow-wrap:anywhere]">
                  {conversion.customer.email ?? 'Unknown'}
                </span>
              }
            />
            <InfoRow
              label="Account"
              value={CUSTOMER_STATUS_LABELS[conversion.customer.status]}
            />
            <InfoRow
              label="Customer"
              value={<Id>{conversion.customer.id}</Id>}
            />
          </InfoList>
          <Link
            href={customerConversionsHref(conversion.customer.id)}
            className={link}
          >
            Their conversions
          </Link>
        </Section>

        <Section title="Timeline">
          <Timeline steps={conversion.timeline} />
        </Section>

        <Section title="Ledger">
          <PostingsList postings={conversion.postings} />
        </Section>

        <Section title="Outbox events">
          <EventsList events={conversion.events} />
        </Section>
      </div>

      <Section title="Audit trail">
        <AuditTrailList trail={conversion.auditTrail} />
      </Section>
    </div>
  )
}

/**
 * One conversion, with what ops needs to understand it: where it
 * stands with the issuer and the sweeper, the customer, the moves, the
 * journals, the outbox events and the audit trail.
 */
export function ConversionDetail({ conversionId }: { conversionId: string }) {
  const conversion = useQuery(opsConversionQueryOptions(conversionId))
  const missing =
    isApiError(conversion.error) && conversion.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/ops/conversions"
        className="self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        All conversions
      </Link>
      {conversion.isError && conversion.data && (
        <Typography variant="body-sm" tone="muted">
          This conversion could not be loaded again. It is shown as it was when
          it last loaded.
        </Typography>
      )}
      <ContentState
        status={
          conversion.isPending
            ? 'loading'
            : showsLoadError(conversion)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the conversion"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing
            ? 'There is no such conversion'
            : 'The conversion did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(conversion.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void conversion.refetch(),
        }}
      >
        {conversion.data && <ConversionView conversion={conversion.data} />}
      </ContentState>
    </div>
  )
}
