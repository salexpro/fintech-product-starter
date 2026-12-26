'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { ShortId, StatusPill } from '@acme/ui'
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
  times,
} from '~components/ops/record/parts'
import { plainWords } from '~components/ops/record/reason-words'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import {
  OUTBOX_REQUEUE_NOTE_LABELS,
  OUTBOX_REQUEUE_NOTES,
} from '~domain/outbox/ops-gate'
import { eventTypeWords } from '~domain/outbox/words'
import { api } from '~lib/api/client'
import type { StepUpApproval } from '~lib/auth/step-up-ui'
import { approving } from '~lib/auth/with-step-up'

import {
  aggregateLabel,
  OUTBOX_STATUS_PILLS,
  outboxEventQueryOptions,
  type OutboxEvent,
} from './outbox-query'

const REQUEUE = '/api/ops/v1/outbox/events/{eventId}/requeue'

const REQUEUE_NOTES = OUTBOX_REQUEUE_NOTES.map((value) => ({
  value,
  label: OUTBOX_REQUEUE_NOTE_LABELS[value],
}))

/** What the code for a requeue is for, to check above it. */
const requeueApproval = (
  event: OutboxEvent,
  note: keyof typeof OUTBOX_REQUEUE_NOTE_LABELS
): StepUpApproval => ({
  title: 'Requeue this event',
  facts: [
    { label: 'Event', value: eventTypeWords(event.type) },
    { label: 'Record', value: aggregateLabel(event.aggregate.type) },
    { label: 'What changed', value: OUTBOX_REQUEUE_NOTE_LABELS[note] },
  ],
})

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
  const afterRequeue = (requeued: OutboxEvent) => {
    queryClient.setQueryData(detail.queryKey, requeued)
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
              const { data } = await approving(
                requeueApproval(event, body.note),
                api.POST(REQUEUE, {
                  params: { path: { eventId: event.eventId }, header },
                  body,
                })
              )
              // A failure is thrown by the client, so an answer is here
              if (!data) throw new Error('No answer')
              return data
            },
            onDone: afterRequeue,
            success:
              'Requeued. It runs with the next round of background work, and the events behind it follow.',
          }),
        ]}
      />
    </div>
  )
}

/** What becomes of an event, and whether somebody has to do something. */
function standingOf({ status, handled }: OutboxEvent): string {
  switch (status) {
    case 'dead':
      return 'It used every attempt. It holds back the later events of its record until somebody requeues it.'
    case 'done':
      return 'It was handled.'
    case 'processing':
      return 'A worker has it. It is done in seconds, or runs again by itself. If its run started an hour ago, the worker stands still.'
    case 'pending':
      return handled
        ? 'It runs again by itself. Nothing needs doing.'
        : 'Nothing in this version handles it. It waits until a release does again.'
  }
}

/** `transferId` as "Transfer id": the payload names its ids in code. */
const keyInWords = (key: string) =>
  plainWords(key.replace(/([a-z])([A-Z])/g, '$1 $2'))

function EventView({ event }: { event: OutboxEvent }) {
  const headingId = useId()
  const { aggregate } = event
  // The button stays on the page after a requeue, with the answer
  const dead = event.status === 'dead'
  const [wasDead, setWasDead] = useState(dead)
  if (dead && !wasDead) setWasDead(true)
  const record = aggregateLabel(aggregate.type)

  return (
    <>
      <RecordHeader
        title={<InWords words={eventTypeWords(event.type)} code={event.type} />}
        status={<StatusPill {...OUTBOX_STATUS_PILLS[event.status]} />}
      >
        {standingOf(event)}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <Section title="Record">
              <Facts>
                <Fact label="Kind">{record}</Fact>
                <Fact label="Id">
                  <ShortId value={aggregate.id} label="record id" />
                </Fact>
              </Facts>
              {aggregate.opsPath && (
                <MoreLink href={aggregate.opsPath}>
                  Open the {record.toLowerCase()}
                </MoreLink>
              )}
            </Section>
            <Section title="Event">
              <Facts>
                <Fact label="Attempts">
                  {`${String(event.attempts)} of ${String(event.maxAttempts)}`}
                </Fact>
                {event.status === 'pending' && (
                  <Fact label="Next attempt" at={event.nextAttemptAt} />
                )}
                {event.requeues > 0 && (
                  <Fact label="Requeued">{times(event.requeues)}</Fact>
                )}
                <Fact label="Added" at={event.createdAt} />
                <Fact label="Run started" at={event.startedAt} />
                <Fact label="Done" at={event.processedAt} />
                {!event.handled && (
                  <Fact label="Handler">Not in this version</Fact>
                )}
                <Fact label="Event id">
                  <ShortId value={event.eventId} label="event id" />
                </Fact>
              </Facts>
            </Section>
          </>
        }
        past={<AuditTrail trail={event.auditTrail} />}
      >
        {wasDead && (
          <ActionsSection title="What to do" headingId={headingId}>
            <RequeueAction event={event} headingId={headingId} />
          </ActionsSection>
        )}
        {/* One that was handled at the first try has nothing to say here */}
        {(event.lastError || event.status !== 'done') && (
          <Section title="Last error">
            {event.lastError ? (
              <>
                <p className="text-body-sm [overflow-wrap:anywhere] whitespace-pre-wrap text-fg">
                  {event.lastError}
                </p>
                <p className="text-caption text-fg-muted">
                  What a provider said is never shown here. The log has the
                  whole error.
                </p>
              </>
            ) : (
              <p className={MUTED}>No failure recorded.</p>
            )}
          </Section>
        )}
        {event.payloadIds.length > 0 && (
          <Section title="Ids in the payload">
            <Facts>
              {event.payloadIds.map(({ key, value }) => (
                <Fact key={key} label={keyInWords(key)}>
                  <ShortId
                    value={value}
                    label={keyInWords(key).toLowerCase()}
                  />
                </Fact>
              ))}
            </Facts>
          </Section>
        )}
      </RecordLayout>
    </>
  )
}

/**
 * One event of the outbox: the record it is about, its attempts, its
 * last error in words, the ids of its payload and, for a dead one, the
 * requeue, closed with its reason when the server would refuse it.
 */
export function OutboxEventDetail({ eventId }: { eventId: string }) {
  const event = useQuery(outboxEventQueryOptions(eventId))
  return (
    <RecordPage
      back={{ href: '/ops/outbox', label: 'The outbox' }}
      noun="event"
      query={event}
    >
      {(data) => <EventView event={data} />}
    </RecordPage>
  )
}
