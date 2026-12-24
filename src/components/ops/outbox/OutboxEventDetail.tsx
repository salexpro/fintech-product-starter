'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { useId, type ReactNode } from 'react'

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  Typography,
} from '@acme/ui'
import {
  OUTBOX_REQUEUE_NOTE_LABELS,
  OUTBOX_REQUEUE_NOTES,
} from '~domain/outbox/ops-gate'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { formatTime } from '~components/ops/holds/holds-query'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { TEXT_LINK } from '~components/ops/text-link'
import { api } from '~lib/api/client'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  aggregateLabel,
  OUTBOX_STATUS_PILLS,
  outboxEventQueryOptions,
  outboxReadKeys,
  type OutboxEvent,
} from './outbox-query'
import { Code } from '~components/ops/Code'

const REQUEUE = '/api/ops/v1/outbox/events/{eventId}/requeue'

const REQUEUE_NOTES = OUTBOX_REQUEUE_NOTES.map((value) => ({
  value,
  label: OUTBOX_REQUEUE_NOTE_LABELS[value],
}))

const LINK =
  'rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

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

/** "62 to 125 minutes", the time a fresh set of attempts takes to fail. */
const windowText = ({
  shortestMinutes,
  longestMinutes,
}: OutboxEvent['retryWindow']) =>
  `${shortestMinutes} to ${longestMinutes} minutes`

/**
 * The requeue of a dead event, behind the gate's answer. It says before
 * the click what a requeue without a fix costs (ADR 0006), and asks for
 * a reason from the fixed list and a fresh code.
 */
function RequeueAction({
  event,
  headingId,
}: {
  event: OutboxEvent
  headingId: string
}) {
  const queryClient = useQueryClient()
  const detail = outboxEventQueryOptions(event.eventId)

  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const afterRequeue = async (requeued: OutboxEvent) => {
    queryClient.setQueryData(detail.queryKey, requeued)
    await Promise.all(
      outboxReadKeys.map((queryKey) =>
        queryClient.invalidateQueries({ queryKey })
      )
    )
  }
  const staleMessage = () => {
    // Loaded again before this is asked, so this is the fresh copy
    const fresh = queryClient.getQueryData<OutboxEvent>(detail.queryKey)
    return fresh && fresh.status !== 'dead'
      ? `This event moved on while you were looking at it, and is ${OUTBOX_STATUS_PILLS[fresh.status].label.toLowerCase()} now. The latest version is shown now. There is nothing left to requeue.`
      : undefined
  }

  return (
    <div className="flex flex-col gap-4">
      {event.status === 'dead' && (
        <p className="text-body-sm text-fg">
          Fix the cause first: release a fix, wait for the provider to answer
          again, or correct the record it needs. A requeue without a fix uses
          another {event.maxAttempts} attempts, over{' '}
          {windowText(event.retryWindow)}, and the event dies again. A requeue
          also lets the events behind it on the same record run.
        </p>
      )}
      <OpsActions
        record={{ id: event.eventId, version: event.version }}
        refetch={refetch}
        staleMessage={staleMessage}
        focusOnClose={headingId}
        permission="ops:outbox:manage"
        readOnlyMessage="Your role can look at background work but cannot change it."
        actions={[
          opsAction({
            id: 'requeue',
            label: 'Requeue',
            gate: event.actions.requeue,
            operationId: 'requeueOutboxEvent',
            confirm: {
              title: 'Requeue this event?',
              description: `It runs again with a fresh set of ${event.maxAttempts} attempts. If the cause is not fixed, it fails for another ${windowText(event.retryWindow)} and is dead again.`,
              note: {
                label: 'What changed',
                placeholder: 'Choose what was fixed',
                options: REQUEUE_NOTES,
                missing: 'Choose what was fixed.',
              },
            },
            send: async (body, header) => {
              const { data } = await api.POST(REQUEUE, {
                params: { path: { eventId: event.eventId }, header },
                body,
              })
              // A failure is thrown by the client, so an answer is here
              if (!data) throw new Error('No answer')
              return data
            },
            onDone: afterRequeue,
            success:
              'Requeued. It runs on the next drain, and the events behind it follow.',
          }),
        ]}
      />
    </div>
  )
}

/** What becomes of an event, and whether somebody has to do something. */
function outlookOf({ status, handled }: OutboxEvent): string {
  switch (status) {
    case 'dead':
      return 'This event used every attempt. It holds back the later events of its record until someone requeues it.'
    case 'done':
      return 'This event was handled.'
    case 'processing':
      return 'A worker has this event. It is done in seconds, or runs again by itself. If its run started an hour ago, the worker stands still.'
    case 'pending':
      return handled
        ? 'This event runs again by itself. Nothing needs doing.'
        : 'No handler in this version takes this event. It waits until a release brings one back.'
  }
}

function EventView({ event }: { event: OutboxEvent }) {
  const pill = OUTBOX_STATUS_PILLS[event.status]
  const headingId = useId()
  const { aggregate } = event

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1" className="[overflow-wrap:anywhere]">
            {event.type}
          </Typography>
          <StatusPill status={pill.status} label={pill.label} />
        </div>
        <Typography tone="muted">{outlookOf(event)}</Typography>
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="The event">
          <InfoList>
            <InfoRow
              label="Record"
              value={
                <span className="[overflow-wrap:anywhere]">
                  {aggregateLabel(aggregate.type)}{' '}
                  {aggregate.opsPath ? (
                    <Link href={aggregate.opsPath} className={TEXT_LINK}>
                      {aggregate.id}
                    </Link>
                  ) : (
                    <code>{aggregate.id}</code>
                  )}
                </span>
              }
            />
            <InfoRow
              label="Attempts"
              numeric
              value={`${event.attempts} of ${event.maxAttempts}`}
            />
            {event.status === 'pending' && (
              <InfoRow
                label="Next attempt"
                value={formatTime(event.nextAttemptAt)}
              />
            )}
            {event.requeues > 0 && (
              <InfoRow
                label="Requeued before"
                numeric
                value={
                  event.requeues === 1 ? 'Once' : `${event.requeues} times`
                }
              />
            )}
            <InfoRow label="Appended" value={formatTime(event.createdAt)} />
            {event.startedAt && (
              <InfoRow
                label="Run started"
                value={formatTime(event.startedAt)}
              />
            )}
            {event.processedAt && (
              <InfoRow label="Done" value={formatTime(event.processedAt)} />
            )}
            <InfoRow
              label="Handler"
              value={
                event.handled
                  ? 'Registered'
                  : 'None in this version, so no drain takes it'
              }
            />
            <InfoRow label="Event id" value={<Code>{event.eventId}</Code>} />
          </InfoList>
        </Section>

        <Section title="Last error">
          {event.lastError ? (
            <>
              <code className="block rounded-control bg-surface-muted p-3 text-body-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
                {event.lastError}
              </code>
              <p className="text-caption text-fg-muted">
                The cause first, with its code. A failed call to a provider says
                which code it had, never what the provider said. The log has the
                whole error.
              </p>
            </>
          ) : (
            <p className="text-body-sm text-fg-muted">No failure recorded.</p>
          )}
        </Section>

        <Section title="Ids in the payload">
          {event.payloadIds.length > 0 ? (
            <InfoList>
              {event.payloadIds.map(({ key, value }) => (
                <InfoRow key={key} label={key} value={<Code>{value}</Code>} />
              ))}
            </InfoList>
          ) : (
            <p className="text-body-sm text-fg-muted">
              The payload has no ids. Only ids are shown.
            </p>
          )}
        </Section>
      </div>

      <ActionsSection title="Requeue" headingId={headingId}>
        <RequeueAction event={event} headingId={headingId} />
      </ActionsSection>

      <AuditTrail trail={event.auditTrail} />
    </div>
  )
}

/**
 * One event of the outbox: the record it is about, its attempts, its
 * last error in words, the ids of its payload and, for a dead one, the
 * requeue, closed with its reason when the server would refuse it.
 */
export function OutboxEventDetail({ eventId }: { eventId: string }) {
  const event = useQuery(outboxEventQueryOptions(eventId))
  const missing = isApiError(event.error) && event.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link href="/ops/outbox" className={`self-start text-body-sm ${LINK}`}>
        The outbox
      </Link>
      {event.isError && event.data && (
        <Typography variant="body-sm" tone="muted">
          This event could not be loaded again. It is shown as it was when it
          last loaded.
        </Typography>
      )}
      <ContentState
        status={
          event.isPending
            ? 'loading'
            : showsLoadError(event)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the event"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing ? 'There is no such event' : 'The event did not load',
          description: missing
            ? 'Check the link, or go back to the outbox.'
            : errorMessage(event.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void event.refetch(),
        }}
      >
        {event.data && <EventView event={event.data} />}
      </ContentState>
    </div>
  )
}
