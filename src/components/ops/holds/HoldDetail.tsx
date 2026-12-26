'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { AmountDisplay, ShortId, StatusPill, Timeline } from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { amountDisplayOf } from '~components/ops/format'
import {
  CustomerCard,
  customerTitle,
} from '~components/ops/record/CustomerCard'
import { Decided } from '~components/ops/record/Decided'
import {
  Fact,
  Facts,
  InWords,
  MoreLink,
  Section,
} from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { customerTransfersHref } from '~components/ops/transfers/transfers-query'
import { providerMatchLabel } from '~domain/compliance/hold-details'
import { houseRuleLabel } from '~domain/compliance/rules'

import { HoldActions } from './HoldActions'
import {
  COUNTERPARTY_KIND_LABELS,
  HOLD_STATE_PILLS,
  holdQueryOptions,
  type Hold,
} from './holds-query'

/** Only transfers are held today (HoldSubjectType). */
const MOVEMENT_TITLES = { out: 'Withdrawal of', in: 'Deposit of' } as const

/** A key of the details in words: `providerListedAs` as "provider listed as". */
const words = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()

const capitalised = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type DetailRow = { label: string; text: string }

/** One value as text: null as None, a known rule or match in words. */
function textOf(key: string, value: unknown): string {
  if (value === null) return 'None'
  if (key === 'rule' && typeof value === 'string') {
    return houseRuleLabel(value) ?? value
  }
  if (key === 'matched' && typeof value === 'string') {
    return providerMatchLabel(value) ?? value
  }
  return String(value)
}

/** The rows of one value, under the label given. */
function rowsOf(label: string, key: string, value: unknown): DetailRow[] {
  if (isRecord(value)) return detailRows(value, label)
  if (Array.isArray(value)) {
    // A list of plain values reads well on one row. A list that holds
    // objects or lists becomes a group of rows per item, numbered
    if (!value.some((item) => typeof item === 'object' && item !== null)) {
      return [
        { label, text: value.map((item) => textOf(key, item)).join(', ') },
      ]
    }
    return value.flatMap((item, index) =>
      rowsOf(`${label} ${index + 1}`, key, item)
    )
  }
  return [{ label, text: textOf(key, value) }]
}

/**
 * The details of a hold as labelled rows. A nested object becomes one
 * row per value, with its name in front of the label (`Provider listed
 * as`). A list of objects becomes a group of rows per item, numbered
 * (`Provider hits 1 list`). A house rule is named in words, and any
 * other value that is not text is written as it reads.
 */
export function detailRows(
  details: Record<string, unknown>,
  prefix = ''
): DetailRow[] {
  return Object.entries(details).flatMap(([key, value]) =>
    rowsOf(
      prefix ? `${prefix} ${words(key)}` : capitalised(words(key)),
      key,
      value
    )
  )
}

/** What was screened: where the money goes or comes from, and since when. */
function Movement({ hold }: { hold: Hold }) {
  const { counterparty, subject } = hold
  return (
    <Section title="Transfer">
      <Facts>
        <Fact label={hold.direction === 'out' ? 'To' : 'From'}>
          {counterparty ? (
            <>
              {COUNTERPARTY_KIND_LABELS[counterparty.kind]}
              <span className="block text-fg-muted">
                {counterparty.reference}
              </span>
            </>
          ) : (
            'Not named'
          )}
        </Fact>
        <Fact label="Held since" at={hold.openedAt} />
        <Fact label="Transfer id">
          <ShortId value={subject.id} label="transfer id" />
        </Fact>
      </Facts>
      <MoreLink href={`/ops/transfers/${subject.id}`}>
        Open the transfer
      </MoreLink>
    </Section>
  )
}

function Found({ hold }: { hold: Hold }) {
  return (
    <Section title="What the check found">
      <Facts>
        <Fact label="Reason">
          <InWords words={hold.reasonLabel} code={hold.reason} />
        </Fact>
        <Fact label="Reference">
          {hold.providerReference ? (
            <ShortId
              value={hold.providerReference}
              label="provider's reference"
            />
          ) : (
            'The provider could not check it'
          )}
        </Fact>
        {detailRows(hold.details).map(({ label, text }) => (
          <Fact key={label} label={label}>
            {text}
          </Fact>
        ))}
      </Facts>
    </Section>
  )
}

function HoldView({ hold }: { hold: Hold }) {
  const headingId = useId()
  const { customer, decision } = hold
  // The buttons stay on the page after one was pressed, with the answer
  const [wasOpen] = useState(hold.state === 'open')

  return (
    <>
      <RecordHeader
        title={
          <>
            {MOVEMENT_TITLES[hold.direction]}{' '}
            <AmountDisplay
              value={hold.amount}
              {...amountDisplayOf(hold.asset)}
            />
          </>
        }
        owner={{ id: customer.id, name: customerTitle(customer) }}
        status={<StatusPill {...HOLD_STATE_PILLS[hold.state]} />}
      >
        {hold.reasonLabel}. {hold.reasonMeaning}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <CustomerCard
              customer={customer}
              more={{
                href: customerTransfersHref(customer.id),
                label: 'All their transfers',
              }}
            />
            <Movement hold={hold} />
          </>
        }
        past={
          <>
            <Section title="Timeline">
              <Timeline steps={hold.timeline} />
            </Section>
            <AuditTrail trail={hold.auditTrail} />
          </>
        }
      >
        <ActionsSection title="Decision" headingId={headingId}>
          {decision && (
            <Decided
              by={decision.by.name ?? decision.by.id}
              at={decision.at}
              why={decision.noteLabel}
            />
          )}
          {wasOpen && <HoldActions hold={hold} headingId={headingId} />}
        </ActionsSection>
        <Found hold={hold} />
      </RecordLayout>
    </>
  )
}

/**
 * One hold: what is held and whose it is, with its state, then the
 * decision, then what matters for it (the movement as it was screened, the
 * customer and what the check found), then the past: the moves so far and
 * the audit trail. Release and Reject are under the decision, each closed
 * with its reason when the server would refuse it.
 */
export function HoldDetail({ holdId }: { holdId: string }) {
  const hold = useQuery(holdQueryOptions(holdId))
  return (
    <RecordPage
      back={{ href: '/ops/holds', label: 'All holds' }}
      noun="hold"
      query={hold}
    >
      {(data) => <HoldView hold={data} />}
    </RecordPage>
  )
}
