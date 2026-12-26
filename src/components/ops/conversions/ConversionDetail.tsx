'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { AmountDisplay, ShortId, StatusPill, Timeline } from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { amountDisplayOf, formatTime } from '~components/ops/format'
import { STUCK_LABELS } from '~components/ops/orders/record-parts'
import {
  CustomerCard,
  namedCustomer,
} from '~components/ops/record/CustomerCard'
import { Events } from '~components/ops/record/Events'
import {
  Fact,
  Facts,
  InWords,
  Section,
  times,
} from '~components/ops/record/parts'
import { Postings } from '~components/ops/record/Postings'
import { reasonInWords } from '~components/ops/record/reason-words'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { isConversionFinal } from '~domain/conversions/conversion'

import { ConversionActions } from './ConversionActions'
import {
  CONVERSION_STATE_LABELS,
  CONVERSION_STATE_PILLS,
  customerConversionsHref,
  opsConversionQueryOptions,
  type OpsConversion,
} from './conversions-query'

/** The two sides of it: what goes in, and what comes out. */
export function sidesOf(
  conversion: Pick<OpsConversion, 'direction' | 'usdAmount' | 'acusdAmount'>
) {
  const usd = (
    <AmountDisplay value={conversion.usdAmount} {...amountDisplayOf('USD')} />
  )
  const acusd = (
    <AmountDisplay
      value={conversion.acusdAmount}
      {...amountDisplayOf('ACUSD')}
    />
  )
  return conversion.direction === 'mint'
    ? { from: usd, to: acusd, into: 'ACUSD' }
    : { from: acusd, to: usd, into: 'dollars' }
}

/** Where the conversion stands, in a sentence. */
function Standing({ conversion }: { conversion: OpsConversion }) {
  if (isConversionFinal(conversion.state)) {
    return conversion.reasonCode ? (
      <InWords
        words={`${reasonInWords(conversion.reasonCode)}.`}
        code={conversion.reasonCode}
      />
    ) : (
      'It has ended.'
    )
  }
  if (conversion.stuck === 'polling_ended') {
    return 'It is still open at the issuer, and nothing asks about it any more. It waits for a person.'
  }
  if (conversion.stuck === 'held_back') {
    return 'A dead event holds it back. Requeue the event: it is below.'
  }
  return conversion.state === 'locked'
    ? 'The issuer has not taken it yet.'
    : `The issuer is asked about it until ${formatTime(conversion.pollingEndsAt)}.`
}

function Terms({ conversion }: { conversion: OpsConversion }) {
  const { from, to } = sidesOf(conversion)
  return (
    <Section title="Conversion">
      <Facts>
        <Fact label="From">{from}</Fact>
        <Fact label="To">{to}</Fact>
        <Fact label="Requested" at={conversion.createdAt} />
      </Facts>
    </Section>
  )
}

/** What the issuer knows it by, and how it is asked about. */
function Issuer({ conversion }: { conversion: OpsConversion }) {
  const asked = !conversion.stuck && !isConversionFinal(conversion.state)
  return (
    <Section title="Issuer">
      <Facts>
        <Fact label="Reference">
          {conversion.issuerReference ? (
            <ShortId
              value={conversion.issuerReference}
              label="issuer's reference"
            />
          ) : (
            'Not taken yet'
          )}
        </Fact>
        <Fact label="Asked">{times(conversion.attempt)}</Fact>
        {asked && <Fact label="Next time" at={conversion.nextAttemptAt} />}
        {asked && <Fact label="Asked until" at={conversion.pollingEndsAt} />}
        {conversion.stuck && (
          <Fact label="Asking stopped" at={conversion.pollingEndsAt} />
        )}
        <Fact label="Conversion id">
          <ShortId value={conversion.id} label="conversion id" />
        </Fact>
      </Facts>
    </Section>
  )
}

function ConversionView({ conversion }: { conversion: OpsConversion }) {
  const headingId = useId()
  const { customer } = conversion
  const { from, into } = sidesOf(conversion)
  // The button stays on the page after its answer, also when it ended
  const [wasOpen] = useState(() => !isConversionFinal(conversion.state))

  return (
    <>
      <RecordHeader
        title={
          <>
            Conversion of {from} to {into}
          </>
        }
        owner={{ id: customer.id, name: conversion.customerName }}
        status={
          <>
            <StatusPill
              status={CONVERSION_STATE_PILLS[conversion.state]}
              label={CONVERSION_STATE_LABELS[conversion.state]}
            />
            {conversion.stuck && (
              <StatusPill
                status="held"
                label={STUCK_LABELS[conversion.stuck]}
              />
            )}
          </>
        }
      >
        <Standing conversion={conversion} />
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <CustomerCard
              customer={namedCustomer(customer, conversion.customerName)}
              more={{
                href: customerConversionsHref(customer.id),
                label: 'All their conversions',
              }}
            />
            <Issuer conversion={conversion} />
          </>
        }
        past={
          <>
            <Section title="Timeline">
              <Timeline steps={conversion.timeline} />
            </Section>
            <Postings postings={conversion.postings} />
            <Events events={conversion.events} />
            <AuditTrail trail={conversion.auditTrail} />
          </>
        }
      >
        {wasOpen && (
          <ActionsSection title="What to do" headingId={headingId}>
            <ConversionActions conversion={conversion} headingId={headingId} />
          </ActionsSection>
        )}
        <Terms conversion={conversion} />
      </RecordLayout>
    </>
  )
}

/**
 * One conversion, with what ops needs to understand it: where it
 * stands with the issuer and the sweeper, the customer, the moves, the
 * journals, the outbox events and the audit trail.
 */
export function ConversionDetail({ conversionId }: { conversionId: string }) {
  const conversion = useQuery(opsConversionQueryOptions(conversionId))
  return (
    <RecordPage
      back={{ href: '/ops/conversions', label: 'All conversions' }}
      noun="conversion"
      query={conversion}
    >
      {(data) => <ConversionView conversion={data} />}
    </RecordPage>
  )
}
