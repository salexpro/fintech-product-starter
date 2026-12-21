'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId, type ReactNode } from 'react'

import {
  AmountDisplay,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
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
import { amountDisplayOf, formatTime } from '~components/ops/holds/holds-query'
import { TEXT_LINK } from '~components/ops/text-link'
import {
  CUSTOMER_STATUS_LABELS,
  TRANSFER_STATE_PILLS,
} from '~components/ops/transfers/transfers-query'
import { errorMessage, isApiError } from '~lib/api/errors'
import {
  pollInterval,
  showsLoadError,
  stopOnClientError,
} from '~lib/api/polling'

import {
  holderWords,
  travelRulePill,
  travelRuleQueryOptions,
  type TravelRule,
} from './travel-rule-query'
import { TravelRuleActions } from './TravelRuleActions'

/** A name or an id with no spaces breaks anywhere on a phone screen. */
function Wrapping({ children }: { children: ReactNode }) {
  return <span className="[overflow-wrap:anywhere]">{children}</span>
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

const amount = (value: string) => (
  <AmountDisplay value={value} {...amountDisplayOf('ACUSD')} />
)

/** Who sends and who receives, or why the names are not here. */
function Names({ record }: { record: TravelRule }) {
  const { names } = record
  return (
    <div className="flex flex-col gap-3">
      {names.status === 'shown' ? (
        <InfoList>
          <InfoRow
            label="Sender"
            value={<Wrapping>{names.originator ?? 'None on record'}</Wrapping>}
          />
          <InfoRow
            label="Recipient"
            value={<Wrapping>{names.recipient ?? 'None on record'}</Wrapping>}
          />
        </InfoList>
      ) : (
        <Typography variant="body-sm" tone="muted">
          {names.status === 'not_permitted'
            ? 'Only a role that decides these records reads the names in them.'
            : names.status === 'deleted'
              ? 'The names were deleted at the end of the retention period.'
              : 'Load the record again to read the names.'}
        </Typography>
      )}
      <Typography variant="body-sm" tone="muted">
        {record.exchange
          ? 'The message to the provider holds both names, the customer number, the address, the amount and the time.'
          : 'No message with these names went to a provider.'}
        {record.namesDeleteAfter
          ? ` The names are deleted after ${formatTime(record.namesDeleteAfter)}.`
          : ''}
      </Typography>
    </div>
  )
}

function Outcome({ record }: { record: TravelRule }) {
  const { assessment, exchange } = record
  return (
    <InfoList>
      <InfoRow
        label="Address check"
        value={
          assessment === null
            ? 'Not made yet'
            : assessment.holderName
              ? `Belongs to ${assessment.holderName}`
              : 'No holder known'
        }
      />
      {assessment && record.heldBy === 'self_hosted' && (
        <InfoRow
          label="Control of the wallet"
          value={assessment.controlShown ? 'Shown' : 'Not shown'}
        />
      )}
      {record.methodLabel && (
        <InfoRow label="How it was met" value={record.methodLabel} />
      )}
      {record.declineLabel && (
        <InfoRow label="Why it was declined" value={record.declineLabel} />
      )}
      {exchange && (
        <>
          <InfoRow label="Message" value={<Code>{exchange.reference}</Code>} />
          <InfoRow label="Sent under" value={<Code>{exchange.key}</Code>} />
        </>
      )}
      {record.state === 'sent' && exchange?.answerDueAt && (
        <InfoRow label="Answer due" value={formatTime(exchange.answerDueAt)} />
      )}
      {exchange?.nextAttemptAt && (
        <InfoRow
          label="Asked again"
          value={formatTime(exchange.nextAttemptAt)}
        />
      )}
      <InfoRow
        label="Details exchanged from"
        numeric
        value={amount(record.thresholds.exchangeFrom)}
      />
      <InfoRow
        label="Control assessed from"
        numeric
        value={amount(record.thresholds.controlFrom)}
      />
    </InfoList>
  )
}

function RecordView({ record }: { record: TravelRule }) {
  const headingId = useId()
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1">
            Travel Rule for {amount(record.amount)}
          </Typography>
          <StatusPill {...travelRulePill(record.state)} />
        </div>
        {record.state === 'in_review' && record.reviewLabel && (
          <Typography tone="muted">
            {record.reviewLabel}. {record.reviewMeaning}
          </Typography>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="What the customer said">
          <InfoList>
            <InfoRow label="Wallet" value={holderWords(record)} />
            <InfoRow
              label="Who receives"
              value={
                record.recipient === 'self' ? 'The customer' : 'Another person'
              }
            />
            <InfoRow
              label="Address"
              value={<Wrapping>{record.address}</Wrapping>}
            />
            <InfoRow label="Made" value={formatTime(record.createdAt)} />
            <InfoRow
              label="Transfer"
              value={
                <Link
                  href={`/ops/transfers/${record.transferId}`}
                  className={`[overflow-wrap:anywhere] ${TEXT_LINK}`}
                >
                  {TRANSFER_STATE_PILLS[record.transferState].label}, open it
                </Link>
              }
            />
          </InfoList>
        </Section>
        <Section title="What was found">
          <Outcome record={record} />
        </Section>
        <Section title="Names">
          <Names record={record} />
        </Section>
        <Section title="Customer">
          <InfoList>
            <InfoRow
              label="Kind"
              value={
                record.customer.kind === 'business' ? 'Business' : 'Person'
              }
            />
            <InfoRow
              label="Account"
              value={CUSTOMER_STATUS_LABELS[record.customer.status]}
            />
            <InfoRow
              label="Identity"
              value={record.customer.verified ? 'Verified' : 'Not verified'}
            />
            <InfoRow
              label="Customer id"
              value={<Code>{record.customer.id}</Code>}
            />
          </InfoList>
        </Section>
      </div>

      <ActionsSection title="Decision" headingId={headingId}>
        {record.decision && (
          <InfoList className="mb-4">
            <InfoRow
              label="Decided by"
              value={record.decision.by.name ?? record.decision.by.id}
            />
            <InfoRow label="When" value={formatTime(record.decision.at)} />
            <InfoRow label="Why" value={record.decision.noteLabel} />
          </InfoList>
        )}
        <TravelRuleActions record={record} headingId={headingId} />
      </ActionsSection>

      <Section title="Timeline">
        <Timeline steps={record.timeline} />
      </Section>
      <AuditTrail trail={record.auditTrail} />
    </div>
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
  const missing = isApiError(record.error) && record.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/ops/travel-rule"
        className={`self-start text-body-sm ${TEXT_LINK}`}
      >
        All Travel Rule records
      </Link>
      {record.isError && record.data && (
        <Typography variant="body-sm" tone="muted">
          This record could not be loaded again. It is shown as it was when it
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
        loadingLabel="Loading the record"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing
            ? 'There is no such record'
            : 'The record did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(record.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void record.refetch(),
        }}
      >
        {record.data && <RecordView record={record.data} />}
      </ContentState>
    </div>
  )
}
