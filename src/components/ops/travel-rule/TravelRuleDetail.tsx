'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { AmountDisplay, ShortId, StatusPill, Timeline } from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { amountDisplayOf } from '~components/ops/format'
import { CustomerCard } from '~components/ops/record/CustomerCard'
import { Decided } from '~components/ops/record/Decided'
import {
  Fact,
  Facts,
  InWords,
  MoreLink,
  MUTED,
  Section,
  When,
} from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import {
  customerTransfersHref,
  TRANSFER_STATE_PILLS,
} from '~components/ops/transfers/transfers-query'
import { pollInterval, stopOnClientError } from '~lib/api/polling'

import {
  holderWords,
  senderOf,
  travelRulePill,
  travelRuleQueryOptions,
  type TravelRule,
} from './travel-rule-query'
import { TravelRuleActions } from './TravelRuleActions'

const amount = (value: string) => (
  <AmountDisplay value={value} {...amountDisplayOf('ACUSD')} />
)

/** Where the record stands, in a sentence or two. */
function standingOf(record: TravelRule): string | null {
  switch (record.state) {
    case 'in_review':
      return record.reviewLabel
        ? `${record.reviewLabel}. ${record.reviewMeaning ?? ''}`
        : null
    case 'recorded':
      return 'Background work looks at the address and at who holds it.'
    case 'sent':
      return 'The provider has the details and has not answered yet.'
    case 'satisfied':
      return record.methodLabel ? `${record.methodLabel}.` : null
    case 'declined':
      return record.declineLabel ? `${record.declineLabel}.` : null
    default:
      return null
  }
}

/** Who sends, who receives and where to, or why the names are not here. */
function Parties({ record }: { record: TravelRule }) {
  const { names } = record
  return (
    <Section title="Who sends and who receives">
      <Facts>
        {names.status === 'shown' && (
          <>
            <Fact label="Sender">
              {names.originator ?? 'No name on record'}
            </Fact>
            <Fact label="Recipient">
              {names.recipient ?? 'No name on record'}
            </Fact>
          </>
        )}
        <Fact label="Who receives">
          {record.recipient === 'self'
            ? 'The customer, as they said'
            : 'Another person, as the customer said'}
        </Fact>
        <Fact label="Wallet">{holderWords(record)}</Fact>
        <Fact label="Address">
          <code>{record.address}</code>
        </Fact>
      </Facts>
      <p className={MUTED}>
        {names.status === 'not_permitted' &&
          'Only a role that decides these records reads the names in them. '}
        {names.status === 'deleted' &&
          'The names were deleted at the end of the retention period. '}
        {names.status === 'left_out' &&
          'Load the record again to read the names. '}
        {record.exchange
          ? 'The message to the provider holds both names, the customer number, the address, the amount and the time.'
          : 'No message with the names went to a provider.'}
        {record.namesDeleteAfter && (
          <>
            {' '}
            The names are deleted after <When at={record.namesDeleteAfter} />.
          </>
        )}
      </p>
    </Section>
  )
}

const isZero = (value: string) => /^0(\.0+)?$/.test(value)

function Found({ record }: { record: TravelRule }) {
  const { assessment, exchange, thresholds } = record
  return (
    <Section title="What was found">
      <Facts>
        <Fact label="Address check">
          {assessment === null
            ? 'Not made yet'
            : assessment.holderName
              ? `Belongs to ${assessment.holderName}`
              : 'No holder known'}
        </Fact>
        {assessment && record.heldBy === 'self_hosted' && (
          <Fact label="Control of the wallet">
            {assessment.controlShown ? 'Shown' : 'Not shown'}
          </Fact>
        )}
        <Fact label="How it was met">{record.methodLabel}</Fact>
        {record.declineLabel && (
          <Fact label="Why it was declined">
            <InWords words={record.declineLabel} code={record.declineReason} />
          </Fact>
        )}
        {exchange && (
          <>
            <Fact label="Message">
              <ShortId value={exchange.reference} label="message reference" />
            </Fact>
            <Fact label="Sent under">
              <ShortId value={exchange.key} label="key it was sent under" />
            </Fact>
            {record.state === 'sent' && (
              <Fact label="Answer due" at={exchange.answerDueAt} />
            )}
            <Fact label="Asked again" at={exchange.nextAttemptAt} />
          </>
        )}
        <Fact label="The rule asks for">
          The details{' '}
          {isZero(thresholds.exchangeFrom) ? (
            'at any amount'
          ) : (
            <>from {amount(thresholds.exchangeFrom)}</>
          )}
          , and control of the wallet from {amount(thresholds.controlFrom)}
        </Fact>
      </Facts>
    </Section>
  )
}

function RecordView({ record }: { record: TravelRule }) {
  const headingId = useId()
  const { customer, decision } = record
  const name = senderOf(record)
  // The buttons stay on the page after one was pressed, with the answer
  const inReview = record.state === 'in_review'
  const [wasInReview, setWasInReview] = useState(inReview)
  if (inReview && !wasInReview) setWasInReview(true)

  return (
    <>
      <RecordHeader
        title={<>Travel Rule for {amount(record.amount)}</>}
        owner={name === null ? undefined : { id: customer.id, name }}
        status={<StatusPill {...travelRulePill(record.state)} />}
      >
        {standingOf(record)}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <CustomerCard
              customer={{
                ...customer,
                name: customer.kind === 'business' ? null : name,
                businessName: customer.kind === 'business' ? name : null,
                email: null,
              }}
              more={{
                href: customerTransfersHref(customer.id),
                label: 'All their transfers',
              }}
            />
            <Section title="Transfer">
              <Facts>
                <Fact label="State">
                  <StatusPill {...TRANSFER_STATE_PILLS[record.transferState]} />
                </Fact>
                <Fact label="Made" at={record.createdAt} />
                <Fact label="Transfer id">
                  <ShortId value={record.transferId} label="transfer id" />
                </Fact>
              </Facts>
              <MoreLink href={`/ops/transfers/${record.transferId}`}>
                Open the transfer
              </MoreLink>
            </Section>
          </>
        }
        past={
          <>
            <Section title="Timeline">
              <Timeline steps={record.timeline} />
            </Section>
            <AuditTrail trail={record.auditTrail} />
          </>
        }
      >
        {(wasInReview || decision) && (
          <ActionsSection title="Decision" headingId={headingId}>
            {decision && (
              <Decided
                by={decision.by.name ?? decision.by.id}
                at={decision.at}
                why={decision.noteLabel}
              />
            )}
            {wasInReview && (
              <TravelRuleActions record={record} headingId={headingId} />
            )}
          </ActionsSection>
        )}
        <Found record={record} />
        <Parties record={record} />
      </RecordLayout>
    </>
  )
}

/**
 * One Travel Rule record: what the customer said about the address,
 * what was found, who sends and who receives, and the decision. While
 * background work moves it the page asks again by itself.
 */
export function TravelRuleDetail({ transferId }: { transferId: string }) {
  const record = useQuery({
    ...travelRuleQueryOptions(transferId),
    refetchInterval: (query) => {
      const data = query.state.data
      if (!data || stopOnClientError(query.state.error)) return false
      return pollInterval({
        isFinal: data.state !== 'recorded' && data.state !== 'sent',
        lastChangedAt: data.timeline.at(-1)?.at ?? data.createdAt,
        now: Date.now(),
      })
    },
  })
  return (
    <RecordPage
      back={{ href: '/ops/travel-rule', label: 'All Travel Rule records' }}
      noun="record"
      query={record}
    >
      {(data) => <RecordView record={data} />}
    </RecordPage>
  )
}
