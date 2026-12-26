'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { AmountDisplay, ShortId, StatusPill } from '@acme/ui'
import { amountDisplayOf, formatTime } from '~components/ops/format'
import {
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_OUTCOME_LABELS,
} from '~domain/integrations/webhooks'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import {
  Fact,
  Facts,
  InWords,
  MoreLink,
  MUTED,
  Section,
} from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { api } from '~lib/api/client'

import {
  DELIVERY_STATE_PILLS,
  deliveryQueryOptions,
  type WebhookDelivery,
} from './integrations-query'

const SEND_AGAIN = '/api/ops/v1/webhook-deliveries/{deliveryId}/send-again'

/** Where the delivery stands, in one sentence. */
function standingOf(delivery: WebhookDelivery): string {
  if (delivery.state === 'delivered') return 'The endpoint took it.'
  if (delivery.state === 'failed') {
    return 'Every try failed, and no more are made. Send it again once the endpoint works.'
  }
  if (delivery.endpoint.status === 'paused') {
    return 'It waits for the endpoint to be resumed.'
  }
  return delivery.nextAttemptAt
    ? `The next try is due at ${formatTime(delivery.nextAttemptAt)}, on the next run of background work after that.`
    : 'It waits for its first try.'
}

/** Every try, oldest first: what came of it, when, and how long it took. */
function Tries({ delivery }: { delivery: WebhookDelivery }) {
  if (delivery.attempts.length === 0) {
    return (
      <Section title="Tries">
        <p className={MUTED}>Not tried yet.</p>
      </Section>
    )
  }
  return (
    <Section title="Tries" flush>
      <ol className="flex flex-col divide-y divide-border">
        {delivery.attempts.map((attempt, index) => (
          <li
            key={attempt.at + index}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-2.5"
          >
            <span className="text-body-sm text-fg">
              {WEBHOOK_OUTCOME_LABELS[attempt.outcome]}
              {attempt.statusCode ? ` (${attempt.statusCode})` : ''}
            </span>
            <span className="text-caption text-fg-muted">
              {formatTime(attempt.at)}, {attempt.durationMs} ms
              {attempt.twoSignatures ? ', signed with both secrets' : ''}
            </span>
          </li>
        ))}
      </ol>
    </Section>
  )
}

/** What the demo's own endpoint got, so a visitor sees both ends. */
function Sink({ sink }: { sink: NonNullable<WebhookDelivery['sink']> }) {
  return (
    <Section title="What the demo's sink received">
      {sink.length === 0 ? (
        <p className={MUTED}>Nothing yet.</p>
      ) : (
        <ol className="flex flex-col gap-4">
          {sink.map((receipt) => (
            <li key={receipt.receivedAt} className="flex flex-col gap-1.5">
              <p className="text-body-sm font-medium text-fg">
                {receipt.signatureChecked
                  ? 'Signature checked'
                  : 'Signature does not match'}
              </p>
              <p className="text-body-sm text-fg">
                The sink answered {receipt.answered}
                {receipt.answered === 503
                  ? ', as it does to the first try of every returned transfer, to show a retry'
                  : ''}
                .
              </p>
              <span className="text-caption text-fg-muted">
                {formatTime(receipt.receivedAt)}
              </span>
              {/* The body as it was signed, every byte. It wraps, so
                      nothing of it is out of sight to the right */}
              <pre className="rounded-control bg-surface-muted p-3 text-caption [overflow-wrap:anywhere] whitespace-pre-wrap">
                <code>{receipt.body}</code>
              </pre>
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}

function DeliveryView({ delivery }: { delivery: WebhookDelivery }) {
  const headingId = useId()
  const queryClient = useQueryClient()
  const detail = deliveryQueryOptions(delivery.id)
  const { event, endpoint } = delivery
  // The button stays on the page after it was pressed, with the answer
  const failed = delivery.state === 'failed'
  const [wasFailed, setWasFailed] = useState(failed)
  if (failed && !wasFailed) setWasFailed(true)

  return (
    <>
      <RecordHeader
        title={
          <>
            {WEBHOOK_EVENT_LABELS[event.type]},{' '}
            <AmountDisplay
              value={event.amount}
              {...amountDisplayOf(event.currency)}
            />
          </>
        }
        status={<StatusPill {...DELIVERY_STATE_PILLS[delivery.state]} />}
      >
        {standingOf(delivery)}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <Section title="What it tells">
              <Facts>
                <Fact label="Event">
                  <InWords
                    words={WEBHOOK_EVENT_LABELS[event.type]}
                    code={event.type}
                  />
                </Fact>
                <Fact label="Happened" at={event.occurredAt} />
                <Fact label="Webhook id">
                  <ShortId value={event.id} label="webhook id" />
                </Fact>
              </Facts>
              <MoreLink href={`/ops/transfers/${event.transferId}`}>
                Open the transfer
              </MoreLink>
            </Section>
            <Section title="Where it goes">
              <Facts>
                <Fact label="URL">{endpoint.url}</Fact>
                <Fact label="Tries now">
                  {`${String(delivery.tries)} of ${String(delivery.maxTries)}`}
                </Fact>
              </Facts>
              <MoreLink href={`/ops/integrations/webhooks/${endpoint.id}`}>
                Open the endpoint
              </MoreLink>
            </Section>
          </>
        }
        past={
          <>
            <Tries delivery={delivery} />
            {delivery.sink && <Sink sink={delivery.sink} />}
            <AuditTrail trail={delivery.auditTrail} />
          </>
        }
      >
        {wasFailed && (
          <ActionsSection title="What to do" headingId={headingId}>
            <OpsActions
              record={delivery}
              refetch={() =>
                queryClient.refetchQueries({ queryKey: detail.queryKey })
              }
              focusOnClose={headingId}
              permission="ops:integrations:manage"
              readOnlyMessage="Your role can look at deliveries but cannot send them again."
              actions={[
                opsAction({
                  id: 'sendAgain',
                  label: 'Send again',
                  description:
                    'It goes out again with the same webhook id, so a receiver that has it already can tell.',
                  gate: delivery.actions.sendAgain,
                  operationId: 'sendWebhookAgain',
                  send: async (body, header) => {
                    const { data } = await api.POST(SEND_AGAIN, {
                      params: { path: { deliveryId: delivery.id }, header },
                      body,
                    })
                    if (!data) throw new Error('No answer')
                    return data
                  },
                  onDone: (next) => {
                    queryClient.setQueryData(detail.queryKey, next)
                  },
                  success:
                    'Queued, with the same webhook id. The first try of a new round goes out on the next run.',
                }),
              ]}
            />
          </ActionsSection>
        )}
      </RecordLayout>
    </>
  )
}

/** One delivery: what it tells, every try, and Send again. */
export function WebhookDeliveryDetail({ deliveryId }: { deliveryId: string }) {
  const query = useQuery({
    ...deliveryQueryOptions(deliveryId),
    // Ask again while it waits, so the next try shows by itself
    refetchInterval: (current) =>
      current.state.data?.state === 'waiting' ? 5_000 : false,
  })
  return (
    <RecordPage
      query={query}
      noun="delivery"
      back={{ href: '/ops/integrations', label: 'All integrations' }}
    >
      {(delivery) => <DeliveryView delivery={delivery} />}
    </RecordPage>
  )
}
