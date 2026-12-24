'use client'

import type { BadgeProps, StatusPillStatus } from '@acme/ui'
import { formatTime } from '~components/ops/holds/holds-query'
import { OPS_NAV } from '~components/ops/ops-nav'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components } from '~lib/api/schema.gen'

export type Alert = components['schemas']['Alert']
export type AlertWatch = components['schemas']['AlertWatch']
type AlertMessage = Alert['messages'][number]

const LIST = '/api/ops/v1/alerts'

/** How often the screen asks again while it is open. */
export const ALERTS_REFETCH_MS = 15_000

/** Every open alert, the most urgent first. */
export const openAlertsQueryOptions = () =>
  $api.queryOptions('get', LIST, {}, readPolicy('listAlerts'))

/** One page of the past ones. */
export const pastAlertsQueryOptions = (cursor?: string) =>
  $api.queryOptions(
    'get',
    LIST,
    { params: { query: { view: 'past', ...(cursor && { cursor }) } } },
    readPolicy('listAlerts')
  )

/** What is watched, and whether messages get out. */
export const alertWatchQueryOptions = () =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/alerts/watch',
    {},
    readPolicy('getAlertWatch')
  )

export const SEVERITY_BADGES = {
  now: { tone: 'danger', label: 'Now' },
  today: { tone: 'warning', label: 'Today' },
} as const satisfies Record<
  Alert['severity'],
  { tone: BadgeProps['tone']; label: string }
>

export const WATCHED_PILLS = {
  fine: { status: 'settled', label: 'Fine' },
  soon: { status: 'held', label: 'Soon' },
  alert: { status: 'failed', label: 'Alert' },
  cannot_tell: { status: 'cancelled', label: 'Cannot tell' },
} as const satisfies Record<
  AlertWatch['watched'][number]['status'],
  { status: StatusPillStatus; label: string }
>

const MESSAGE_LABELS: Record<AlertMessage['kind'], string> = {
  opened: 'It began',
  reminder: 'Said again',
  closed: 'It was over',
}

/** What a message was for, and when it got out: "It began. Sent 23 Dec". */
export function messageInWords(message: AlertMessage): string {
  const { kind, lastError, sentAt, times } = message
  const isRepeated = times > 1
  const what = `${MESSAGE_LABELS[kind]}${isRepeated ? ` ${times} times` : ''}`
  if (sentAt) {
    return `${what}. ${isRepeated ? 'The last was sent' : 'Sent'} ${formatTime(sentAt)}`
  }
  const why = lastError ? ` (${lastError})` : ''
  return `${what}. ${isRepeated ? 'The last is not sent yet' : 'Not sent yet'}${why}`
}

/** What the menu of the console calls the screen an alert sends to. */
export function screenName(screen: string): string {
  const [path] = screen.split('?')
  const links = OPS_NAV.flatMap((group) => group.links)
  return links.find(({ href }) => href === path)?.label ?? path
}
