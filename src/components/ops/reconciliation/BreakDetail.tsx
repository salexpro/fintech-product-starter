'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { Button, ShortId, StatusPill, Timeline } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import {
  Fact,
  Facts,
  MoreLink,
  MUTED,
  Notice,
  Section,
} from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import {
  KIND_LABELS,
  TRANSFER_STATE_PILLS,
} from '~components/ops/transfers/transfers-query'

import { BreakActions } from './BreakActions'
import { Usd } from './parts'
import {
  BREAK_PILLS,
  breakQueryOptions,
  formatDay,
  formatUtc,
  LINE_KIND_LABELS,
  movementLabel,
  type ReconBreak,
} from './recon-query'

function LineFacts({ line }: { line: NonNullable<ReconBreak['line']> }) {
  return (
    <>
      <Facts>
        <Fact label="Amount">
          <Usd value={line.amount} plus />
        </Fact>
        <Fact label="Kind">{LINE_KIND_LABELS[line.kind]}</Fact>
        <Fact label="Booked">{formatUtc(line.bookedAt)}</Fact>
        <Fact label="The bank says">{line.description}</Fact>
        {line.providerReference && (
          <Fact label="Reference">
            <ShortId value={line.providerReference} label="bank's reference" />
          </Fact>
        )}
      </Facts>
      <MoreLink href={`/ops/reconciliation/days/${line.statementId}`}>
        The statement of {formatDay(line.statementDay)}
      </MoreLink>
    </>
  )
}

function OurSide({ record }: { record: ReconBreak }) {
  const { journal, transfer, order } = record
  if (!journal && !transfer && !order) {
    return <p className={MUTED}>No record here fits the line of the bank.</p>
  }
  return (
    <>
      {journal ? (
        <Facts>
          <Fact label="Amount">
            <Usd value={journal.amount} plus />
          </Fact>
          <Fact label="Kind">{movementLabel(journal.kind)}</Fact>
          <Fact label="Dated">{formatUtc(journal.at)}</Fact>
        </Facts>
      ) : (
        <p className={MUTED}>The ledger has not booked it.</p>
      )}
      {transfer && (
        <MoreLink href={`/ops/transfers/${transfer.id}`}>
          The transfer: {KIND_LABELS[transfer.kind].toLowerCase()} of{' '}
          <Usd value={transfer.amount} />,{' '}
          {TRANSFER_STATE_PILLS[transfer.state].label.toLowerCase()}
        </MoreLink>
      )}
      {order && (
        <MoreLink href={`/ops/orders/${order.id}`}>
          The order: {order.side} {order.symbol}
        </MoreLink>
      )}
      {journal && (
        <MoreLink href={`/ops/ledger/${journal.id}`}>The journal</MoreLink>
      )}
    </>
  )
}

/** Where the next step is taken, when it is not on this page. */
function workplaceOf(record: ReconBreak) {
  if (record.type !== 'not_in_ledger' || record.state !== 'open') return null
  if (record.transfer) {
    return { href: `/ops/transfers/${record.transfer.id}`, label: 'transfer' }
  }
  return record.order
    ? { href: `/ops/orders/${record.order.id}`, label: 'order' }
    : null
}

/** What to do next, or why there is nothing. */
function nextStepOf(record: ReconBreak): string {
  if (record.nextStep) return record.nextStep
  if (record.state === 'cleared') {
    return record.line && record.otherLine
      ? 'Nothing. Another line of the bank cancels this one out.'
      : 'Nothing. The missing side came, and the two match exactly.'
  }
  return `This break has ended. ${record.reasonLabel}.`
}

function BreakView({ record }: { record: ReconBreak }) {
  const headingId = useId()
  const workplace = workplaceOf(record)
  // The buttons stay on the page after one was pressed, with the answer
  const [wasOpen] = useState(record.state === 'open')

  return (
    <>
      <RecordHeader
        title={
          <>
            {record.typeLabel}: <Usd value={record.difference} plus />
          </>
        }
        status={<StatusPill {...BREAK_PILLS[record.state]} />}
      >
        {record.meaning}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <Section title="At the bank">
              {record.line ? (
                <LineFacts line={record.line} />
              ) : (
                <p className={MUTED}>
                  {record.otherLine
                    ? 'The bank had not booked it when this break opened.'
                    : 'No statement has it.'}
                </p>
              )}
            </Section>
            <Section title="In our ledger">
              <OurSide record={record} />
            </Section>
            {record.otherLine && (
              <Section
                title={
                  record.line
                    ? 'The line that cancels it'
                    : 'The line that came'
                }
              >
                <LineFacts line={record.otherLine} />
              </Section>
            )}
          </>
        }
        past={
          <>
            {record.timeline.length > 0 && (
              <Section title="Timeline">
                <Timeline steps={record.timeline} />
              </Section>
            )}
            <AuditTrail trail={record.auditTrail} />
          </>
        }
      >
        <ActionsSection title="What to do" headingId={headingId}>
          <p className="text-body-sm text-fg">{nextStepOf(record)}</p>
          {record.matchedSince && (
            <Notice tone="info">
              Its other side has come since it was accepted, and the two match.
              It no longer counts in the difference.
            </Notice>
          )}
          {workplace && (
            <Button asChild className="self-start">
              <Link href={workplace.href}>Open the {workplace.label}</Link>
            </Button>
          )}
          {wasOpen && record.reasons.length > 0 && (
            <BreakActions record={record} headingId={headingId} />
          )}
        </ActionsSection>
      </RecordLayout>
    </>
  )
}

/** One break: what it is, what to do next, and both sides of it. */
export function BreakDetail({ breakId }: { breakId: string }) {
  const record = useQuery(breakQueryOptions(breakId))
  return (
    <RecordPage
      back={{ href: '/ops/reconciliation?view=breaks', label: 'All breaks' }}
      noun="break"
      query={record}
    >
      {(data) => <BreakView record={data} />}
    </RecordPage>
  )
}
