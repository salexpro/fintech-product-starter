'use client'

import { queryOptions } from '@tanstack/react-query'

import { $api, api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, operations } from '~lib/api/schema.gen'

export type OutboxSummary = components['schemas']['OutboxSummary']
export type OutboxEvent = components['schemas']['OutboxEvent']
export type OutboxEventSummary = components['schemas']['OutboxEventSummary']
export type OutboxStatus = components['schemas']['OutboxStatus']
export type OutboxSwitch = components['schemas']['OutboxSwitch']
export type OutboxEventActionAnswer =
  components['schemas']['OutboxEventActionAnswer']

/** What the list of events takes in its query string. */
export type OutboxEventsQuery = NonNullable<
  operations['listOutboxEvents']['parameters']['query']
>

const SUMMARY = '/api/ops/v1/outbox/summary'
const EVENTS = '/api/ops/v1/outbox/events'
const EVENT = '/api/ops/v1/outbox/events/{eventId}'
const SWITCHES = '/api/ops/v1/switches'

/** The counts and the oldest pending event, with its cache key. */
export const outboxSummaryQueryOptions = () =>
  $api.queryOptions('get', SUMMARY, {}, readPolicy('getOutboxSummary'))

/** One page of events, for the filters and cursor given. */
export const outboxEventsQueryOptions = (query: OutboxEventsQuery) =>
  $api.queryOptions(
    'get',
    EVENTS,
    { params: { query } },
    readPolicy('listOutboxEvents')
  )

/** One event. */
export const outboxEventQueryOptions = (eventId: string) =>
  $api.queryOptions(
    'get',
    EVENT,
    { params: { path: { eventId } } },
    readPolicy('getOutboxEvent')
  )

/** The switches. */
export const switchesQueryOptions = () =>
  $api.queryOptions('get', SWITCHES, {}, readPolicy('listOutboxSwitches'))

export const emergencyStopQueryKey = ['emergencyStop'] as const

/**
 * Whether the emergency stop is on, for the banner of every console
 * page. It reads the switches under a key of its own: the banner is in
 * the layout, which hydrates before the page, and a page that found the
 * switches already in the cache would not match its server HTML. A
 * change made on the outbox screen writes this key too.
 */
export const emergencyStopQueryOptions = () =>
  queryOptions({
    queryKey: emergencyStopQueryKey,
    queryFn: async () => {
      const { data } = await api.GET(SWITCHES)
      // A failure is thrown by the client, so an answer is here
      if (!data) throw new Error('No answer')
      return data.switches.some(
        (known) => known.kind === 'emergency_stop' && known.on
      )
    },
    ...readPolicy('listOutboxSwitches'),
  })

/** The start of the keys of every outbox read, to refresh them at once. */
export const outboxReadKeys = [
  ['get', SUMMARY],
  ['get', EVENTS],
  ['get', SWITCHES],
  emergencyStopQueryKey,
] as const

/** How each status of an event is shown, with a pill of the kit. */
export const OUTBOX_STATUS_PILLS = {
  pending: { status: 'pending', label: 'Pending' },
  processing: { status: 'processing', label: 'Processing' },
  done: { status: 'settled', label: 'Done' },
  dead: { status: 'failed', label: 'Dead' },
} as const satisfies Record<OutboxStatus, { status: string; label: string }>

/** The kinds of record an event can be about, in words. */
export const AGGREGATE_LABELS: Record<string, string> = {
  transfer: 'Transfer',
  order: 'Order',
  conversion: 'Conversion',
  screening_hold: 'Hold',
  kyc_application: 'Identity review',
  kyb_application: 'Business review',
  customer: 'Customer',
  announcement: 'Announcement',
  webhook_delivery: 'Webhook delivery',
}

/** A record's kind in words, or the kind as it is. */
export const aggregateLabel = (type: string) => AGGREGATE_LABELS[type] ?? type

/** How long a wait was, in words: 45 seconds, 12 minutes, 3 hours. */
export function waitedFor(seconds: number): string {
  const plural = (count: number, unit: string) =>
    `${count} ${unit}${count === 1 ? '' : 's'}`
  if (seconds < 90) return plural(Math.max(0, Math.round(seconds)), 'second')
  if (seconds < 90 * 60) return plural(Math.round(seconds / 60), 'minute')
  if (seconds < 48 * 3600) return plural(Math.round(seconds / 3600), 'hour')
  return plural(Math.round(seconds / 86_400), 'day')
}

/** The first part of an id, enough to tell rows apart in a list. */
export const shortId = (id: string) =>
  id.length > 13 ? `${id.slice(0, 8)}...` : id
