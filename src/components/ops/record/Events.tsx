'use client'

import { useState } from 'react'

import { Button, DataTable, StatusPill, type DataTableColumn } from '@acme/ui'
import { formatListTime } from '~components/ops/format'
import { RowLink } from '~components/ops/list-parts'
import {
  OUTBOX_STATUS_PILLS,
  type OutboxStatus,
} from '~components/ops/outbox/outbox-query'
import { eventTypeWords } from '~domain/outbox/words'

import { InWords, MUTED, Section } from './parts'

/** An event as the page of any record has it. */
export interface RecordEvent {
  eventId: string
  type: string
  status: OutboxStatus
  attempts: number
  createdAt: string
  /** What went wrong the last time, in words, where the page is told. */
  lastError?: string | null
}

const COLUMNS: DataTableColumn<RecordEvent>[] = [
  {
    id: 'type',
    header: 'Event',
    grow: true,
    nowrap: false,
    cell: (event) => (
      <>
        <InWords words={eventTypeWords(event.type)} code={event.type} />
        {event.status !== 'done' && event.lastError && (
          <span className="block text-caption text-fg-muted">
            {event.lastError}
          </span>
        )}
      </>
    ),
  },
  {
    id: 'status',
    header: 'Status',
    width: '7.5rem',
    onSmall: 'aside',
    cell: (event) => (
      <StatusPill quiet {...OUTBOX_STATUS_PILLS[event.status]} />
    ),
  },
  {
    id: 'attempts',
    header: 'Attempts',
    numeric: true,
    width: '5.5rem',
    hideOnSmall: true,
    cell: (event) => String(event.attempts),
  },
  {
    id: 'at',
    header: 'Added',
    numeric: true,
    width: '9rem',
    onSmall: 'line',
    cell: (event) => formatListTime(event.createdAt),
  },
]

/** How many of the last events are shown before somebody asks for more. */
const LATEST = 5

/**
 * The work the record left for the background, oldest first. Each row opens
 * its event, where a dead one can be requeued. An order that waits is asked
 * about for days, one event each time, so of many only the last are shown,
 * and every one that is not done. Null for a role that does not read the
 * outbox.
 */
export function Events({ events }: { events: readonly RecordEvent[] | null }) {
  const [all, setAll] = useState(false)
  if (events === null || events.length === 0) {
    return (
      <Section title="Outbox events">
        <p className={MUTED}>
          {events === null
            ? 'Your role does not read the outbox.'
            : 'It has left no work for the background.'}
        </p>
      </Section>
    )
  }
  const shown = all
    ? events
    : events.filter(
        ({ status }, index) =>
          status !== 'done' || index >= events.length - LATEST
      )
  const earlier = events.length - shown.length
  return (
    <Section title="Outbox events" flush>
      <DataTable
        columns={COLUMNS}
        rows={shown}
        rowKey={(event) => event.eventId}
        rowHref={(event) => `/ops/outbox/${event.eventId}`}
        linkAs={RowLink}
        caption="The outbox events of this record, oldest first"
        empty={{ title: 'No events' }}
        // Loaded with the record, so there is no load to keep room for
        minHeight={0}
      />
      {earlier > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
          <p className={MUTED}>
            {earlier === 1
              ? 'One earlier event is done.'
              : `${String(earlier)} earlier events are done.`}
          </p>
          <Button size="sm" variant="outline" onClick={() => setAll(true)}>
            Show all
          </Button>
        </div>
      )}
      {events.some((event) => event.status === 'dead') && (
        <p className={`border-t border-border px-4 py-3 ${MUTED}`}>
          A dead event holds back the ones after it. Open it to see what went
          wrong. An ops admin can requeue it there.
        </p>
      )}
    </Section>
  )
}
