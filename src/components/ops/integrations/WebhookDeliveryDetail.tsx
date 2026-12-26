'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'

import {
  AmountDisplay,
  InfoList,
  InfoRow,
  StatusPill,
  Typography,
} from '@acme/ui'
import { amountDisplayOf, formatTime } from '~components/ops/format'
import {
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_OUTCOME_LABELS,
} from '~domain/integrations/webhooks'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { Id, Section } from '~components/ops/orders/record-parts'
import { TEXT_LINK } from '~components/ops/text-link'
import { api } from '~lib/api/client'

import {
  DELIVERY_STATE_PILLS,
  deliveryListsKey,
  deliveryQueryOptions,
  type WebhookDelivery,
} from './integrations-query'
import { RecordShell } from './RecordShell'

const SEND_AGAIN = '/api/ops/v1/webhook-deliveries/{deliveryId}/send-again'

/** Where the delivery stands, in one sentence. */
function standing(delivery: WebhookDelivery): string {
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

function DeliveryView({ delivery }: { delivery: WebhookDelivery }) {
  const headingId = useId()
  const queryClient = useQueryClient()
  const detail = deliveryQueryOptions(delivery.id)
  const trail = delivery.auditTrail

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1">
            {WEBHOOK_EVENT_LABELS[delivery.event.type]}
          </Typography>
          <StatusPill {...DELIVERY_STATE_PILLS[delivery.state]} />
        </div>
        <Typography tone="muted">{standing(delivery)}</Typography>
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="What it tells">
          <InfoList>
            <InfoRow label="Webhook id" value={<Id>{delivery.event.id}</Id>} />
            <InfoRow label="Type" value={<Id>{delivery.event.type}</Id>} />
            <InfoRow
              label="Amount"
              numeric
              value={
                <AmountDisplay
                  value={delivery.event.amount}
                  {...amountDisplayOf(delivery.event.currency)}
                />
              }
            />
            <InfoRow
              label="Transfer"
              value={
                <Link
                  href={`/ops/transfers/${delivery.event.transferId}`}
                  className={TEXT_LINK}
                >
                  <Id>{delivery.event.transferId}</Id>
                </Link>
              }
            />
            <InfoRow
              label="Happened"
              value={formatTime(delivery.event.occurredAt)}
            />
          </InfoList>
        </Section>
        <Section title="Where it goes">
          <InfoList>
            <InfoRow label="URL" value={<Id>{delivery.endpoint.url}</Id>} />
            <InfoRow
              label="Tries this round"
              numeric
              value={`${delivery.tries} of ${delivery.maxTries}`}
            />
          </InfoList>
          <Link
            href={`/ops/integrations/webhooks/${delivery.endpoint.id}`}
            className={`self-start text-body-sm ${TEXT_LINK}`}
          >
            The endpoint
          </Link>
        </Section>
      </div>

      <ActionsSection title="Send it again" headingId={headingId}>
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
              onDone: async (next) => {
                queryClient.setQueryData(detail.queryKey, next)
                await queryClient.invalidateQueries({
                  queryKey: deliveryListsKey,
                })
              },
              success:
                'Queued, with the same webhook id. The first try of a new round goes out on the next run.',
            }),
          ]}
        />
      </ActionsSection>

      <Section title="Tries">
        {delivery.attempts.length === 0 ? (
          <p className="text-body-sm text-fg-muted">Not tried yet.</p>
        ) : (
          <ol className="flex flex-col divide-y divide-border">
            {delivery.attempts.map((attempt, index) => (
              <li
                key={attempt.at + index}
                className="flex flex-col gap-0.5 py-2"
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
        )}
      </Section>

      {delivery.sink && (
        <Section title="What the demo's sink received">
          {delivery.sink.length === 0 ? (
            <p className="text-body-sm text-fg-muted">Nothing yet.</p>
          ) : (
            <ol className="flex flex-col gap-4">
              {delivery.sink.map((receipt) => (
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
      )}

      <AuditTrail trail={trail} />
    </div>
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
    <RecordShell
      query={query}
      noun="delivery"
      back={{ href: '/ops/integrations', label: 'All integrations' }}
    >
      {(delivery) => <DeliveryView delivery={delivery} />}
    </RecordShell>
  )
}
