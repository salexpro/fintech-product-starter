'use client'

import { queryOptions } from '@tanstack/react-query'

import type { AuditSeverity } from '~domain/audit/types'
import { $api, api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, operations } from '~lib/api/schema.gen'

export type AuditEntry = components['schemas']['AuditEntry']
export type AuditEntrySummary = components['schemas']['AuditEntrySummary']
export type AuditListQuery = NonNullable<
  operations['listAuditEntries']['parameters']['query']
>

/** How far back the list looks: a choice a person makes, not a date. */
export const AUDIT_PERIODS = {
  any: { label: 'Any time', ms: null },
  '1h': { label: 'The last hour', ms: 3_600_000 },
  '24h': { label: 'The last day', ms: 86_400_000 },
  '7d': { label: 'The last 7 days', ms: 7 * 86_400_000 },
  '30d': { label: 'The last 30 days', ms: 30 * 86_400_000 },
} as const

export type AuditPeriod = keyof typeof AUDIT_PERIODS

/**
 * One page of the log. The period becomes a start time when the page
 * is asked for, so the key holds the period and not a time that would
 * change on every render.
 */
export const auditListQueryOptions = (
  filters: Omit<AuditListQuery, 'from' | 'to'>,
  period: AuditPeriod
) =>
  queryOptions({
    queryKey: ['listAuditEntries', filters, period] as const,
    queryFn: async () => {
      const ms = AUDIT_PERIODS[period].ms
      const { data } = await api.GET('/api/ops/v1/audit', {
        params: {
          query: {
            ...filters,
            ...(ms === null
              ? {}
              : { from: new Date(Date.now() - ms).toISOString() }),
          },
        },
      })
      // A failure is thrown by the client, so an answer is here
      if (!data) throw new Error('No answer')
      return data
    },
    ...readPolicy('listAuditEntries'),
  })

/** One row of the log. */
export const auditEntryQueryOptions = (auditId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/audit/{auditId}',
    { params: { path: { auditId } } },
    readPolicy('getAuditEntry')
  )

/** An action in words: outbox.event.requeued is "Outbox event requeued". */
export function actionWords(action: string): string {
  const words = action.replace(/[._]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const ACTOR_KINDS = {
  user: 'a customer',
  operator: 'staff',
  api_key: 'an API key',
  system: 'the system',
} as const

/** Who acted, in words: a name, an id, or the system. */
export function actorText(actor: {
  type: keyof typeof ACTOR_KINDS
  id: string | null
  name: string | null
}): string {
  if (actor.type === 'system') return 'the system'
  return actor.name ?? actor.id ?? ACTOR_KINDS[actor.type]
}

/** How each severity is shown, with a badge of the kit. */
export const SEVERITY_BADGES = {
  info: { tone: 'neutral', label: 'Info' },
  low: { tone: 'neutral', label: 'Low' },
  medium: { tone: 'info', label: 'Medium' },
  high: { tone: 'warning', label: 'High' },
  critical: { tone: 'danger', label: 'Critical' },
} as const satisfies Record<
  AuditSeverity,
  { tone: 'neutral' | 'info' | 'warning' | 'danger'; label: string }
>
