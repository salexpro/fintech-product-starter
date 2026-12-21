'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'

import {
  Button,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  Timeline,
  Typography,
} from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { Code } from '~components/ops/Code'
import { Section } from '~components/ops/orders/record-parts'
import { KIND_LABELS } from '~components/ops/transfers/transfers-query'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { BreakActions } from './BreakActions'
import { Notice, Usd } from './parts'
import {
  BREAK_PILLS,
  breakQueryOptions,
  formatDay,
  formatUtc,
  LINE_KIND_LABELS,
  movementLabel,
  type ReconBreak,
} from './recon-query'

const LINK =
  'rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

const muted = 'text-body-sm text-fg-muted'

function LineFacts({ line }: { line: NonNullable<ReconBreak['line']> }) {
  return (
    <div className="flex flex-col gap-4">
      <InfoList>
        <InfoRow
          label="Amount"
          numeric
          value={<Usd value={line.amount} plus />}
        />
        <InfoRow label="Kind" value={LINE_KIND_LABELS[line.kind]} />
        <InfoRow label="Booked" value={formatUtc(line.bookedAt)} />
        <InfoRow
          label="Reference of the bank"
          value={
            line.providerReference ? (
              <Code>{line.providerReference}</Code>
            ) : (
              'None'
            )
          }
        />
        {line.description && (
          <InfoRow
            label="The bank says"
            value={
              <span className="[overflow-wrap:anywhere]">
                {line.description}
              </span>
            }
          />
        )}
      </InfoList>
      <Link
        href={`/ops/reconciliation/days/${line.statementId}`}
        className={`self-start text-body-sm ${LINK}`}
      >
        The statement of {formatDay(line.statementDay)}
      </Link>
    </div>
  )
}

function OurSide({ record }: { record: ReconBreak }) {
  const { journal, transfer, order } = record
  if (!journal && !transfer && !order) {
    return <p className={muted}>No record here fits the line of the bank.</p>
  }
  return (
    <div className="flex flex-col gap-4">
      {journal ? (
        <InfoList>
          <InfoRow
            label="Amount"
            numeric
            value={<Usd value={journal.amount} plus />}
          />
          <InfoRow label="Kind" value={movementLabel(journal.kind)} />
          <InfoRow label="Dated" value={formatUtc(journal.at)} />
        </InfoList>
      ) : (
        <p className={muted}>The ledger has not booked it.</p>
      )}
      <div className="flex flex-col items-start gap-2 text-body-sm">
        {transfer && (
          <Link href={`/ops/transfers/${transfer.id}`} className={LINK}>
            The transfer: {KIND_LABELS[transfer.kind].toLowerCase()} of $
            {transfer.amount}, {transfer.state}
          </Link>
        )}
        {order && (
          <Link href={`/ops/orders/${order.id}`} className={LINK}>
            The order: {order.side} {order.symbol}
          </Link>
        )}
        {journal && (
          <Link href={`/ops/ledger/${journal.id}`} className={LINK}>
            The journal
          </Link>
        )}
      </div>
    </div>
  )
}

function BreakView({ record }: { record: ReconBreak }) {
  const headingId = useId()
  const pill = BREAK_PILLS[record.state]
  // Where the next step is taken, when it is not on this page
  const workplace =
    record.type !== 'not_in_ledger' || record.state !== 'open'
      ? null
      : record.transfer
        ? { href: `/ops/transfers/${record.transfer.id}`, label: 'transfer' }
        : record.order
          ? { href: `/ops/orders/${record.order.id}`, label: 'order' }
          : null

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1">
            {record.typeLabel}: <Usd value={record.difference} plus />
          </Typography>
          <StatusPill status={pill.status} label={pill.label} />
        </div>
        <Typography tone="muted">{record.meaning}</Typography>
      </div>

      {record.matchedSince && (
        <Notice tone="info">
          Its other side has come since it was accepted, and the two match. It
          no longer counts in the difference.
        </Notice>
      )}

      <ActionsSection title="What to do" headingId={headingId}>
        <div className="flex flex-col gap-4">
          <p className="text-body-sm text-fg">
            {record.nextStep ??
              (record.state === 'cleared'
                ? record.line && record.otherLine
                  ? 'Nothing. Another line of the bank cancels this one out.'
                  : 'Nothing. The missing side came, and the two match exactly.'
                : `This break has ended. ${record.reasonLabel}.`)}
          </p>
          {workplace && (
            <Button asChild className="self-start">
              <Link href={workplace.href}>Open the {workplace.label}</Link>
            </Button>
          )}
          {record.reasons.length > 0 && (
            <BreakActions record={record} headingId={headingId} />
          )}
        </div>
      </ActionsSection>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="At the bank">
          {record.line ? (
            <LineFacts line={record.line} />
          ) : (
            <p className={muted}>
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
              record.line ? 'The line that cancels it' : 'The line that came'
            }
          >
            <LineFacts line={record.otherLine} />
          </Section>
        )}
      </div>

      {record.timeline.length > 0 && (
        <Section title="Timeline">
          <Timeline steps={record.timeline} />
        </Section>
      )}
      <AuditTrail trail={record.auditTrail} />
    </div>
  )
}

/** One break: what it is, what to do next, and both sides of it. */
export function BreakDetail({ breakId }: { breakId: string }) {
  const record = useQuery(breakQueryOptions(breakId))
  const missing = isApiError(record.error) && record.error.status === 404
  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/ops/reconciliation?view=breaks"
        className={`self-start text-body-sm ${LINK}`}
      >
        All breaks
      </Link>
      {record.isError && record.data && (
        <Typography variant="body-sm" tone="muted">
          This break could not be loaded again. It is shown as it was when it
          last loaded.
        </Typography>
      )}
      <ContentState
        status={
          record.isPending
            ? 'loading'
            : showsLoadError(record)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the break"
        loading={<Skeleton className="h-60 w-full" />}
        error={{
          title: missing ? 'There is no such break' : 'The break did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(record.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void record.refetch(),
        }}
      >
        {record.data && <BreakView record={record.data} />}
      </ContentState>
    </div>
  )
}
