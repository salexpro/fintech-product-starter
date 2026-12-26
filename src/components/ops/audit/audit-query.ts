'use client'

import { queryOptions } from '@tanstack/react-query'

import type { AuditAction, AuditSeverity } from '~domain/audit/types'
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

/**
 * Each action in words. A trail line adds who did it: "Transfer created
 * by Jordan Lee", "Hold released by Riley Chen". So each one names the
 * thing once and says what happened to it, and reads with "by" and a
 * name after it. Every action of the code is here, so a new one cannot
 * be shown without words of its own.
 */
const ACTION_WORDS = {
  'alerts.alert.taken': 'Alert taken',
  'approvals.request.approved': 'Request approved',
  'approvals.request.declined': 'Request declined',
  'approvals.request.filed': 'Second person asked for',
  'approvals.request.lapsed': 'Request lapsed',
  'approvals.request.withdrawn': 'Request withdrawn',
  'auth.account.recovered': 'Got back into an account',
  'auth.authenticator.added': 'Authenticator app set up',
  'auth.backup_codes.made': 'New backup codes',
  'auth.passkey.added': 'Passkey added',
  'auth.passkey.removed': 'Passkey removed',
  'auth.passkey.renamed': 'Passkey renamed',
  'auth.password_link.sent': 'Link to a new password sent',
  'auth.recovery.failed': 'Wrong code, not signed in',
  'auth.sessions.revoked': 'Sessions signed out',
  'auth.step_up.bypassed': 'Request without step-up',
  'auth.step_up.failed': 'Step-up failed',
  'auth.step_up.verified': 'Step-up passed',
  'authz.roles.changed': 'Roles changed',
  'business.application.decided': 'Business application decided',
  'business.application.decision_refused':
    'Refused decision on own business application',
  'business.application.saved': 'Business application saved',
  'business.application.started': 'Business application started',
  'business.application.submitted': 'Business application submitted',
  'compliance.hold.opened': 'Hold opened',
  'compliance.hold.rejected': 'Hold rejected',
  'compliance.hold.released': 'Hold released',
  'conversions.conversion.confirmed': 'Conversion confirmed',
  'conversions.conversion.ended_by_lost_run':
    'Conversion ended as an earlier run decided',
  'conversions.conversion.failed': 'Conversion failed',
  'conversions.conversion.polling_restarted':
    'Checks with the issuer restarted',
  'conversions.conversion.requested': 'Conversion requested',
  'conversions.conversion.submitted': 'Conversion sent to the issuer',
  'customers.customer.kind_changed': 'Customer changed to a business',
  'customers.customer.level_changed': 'Limits of a customer changed',
  'customers.customer.status_changed': 'Customer status changed',
  'customers.customer.verified': 'Customer verified',
  'customers.customer.viewed': 'Customer page opened',
  'integrations.api_key.created': 'Partner API key made',
  'integrations.api_key.revoked': 'Partner API key revoked',
  'integrations.api_key.rotated': 'Partner API key rotated',
  'integrations.webhook_delivery.sent_again': 'Webhook sent again',
  'integrations.webhook_endpoint.created': 'Webhook endpoint added',
  'integrations.webhook_endpoint.paused': 'Webhook endpoint paused',
  'integrations.webhook_endpoint.resumed': 'Webhook endpoint resumed',
  'integrations.webhook_endpoint.secret_rotated':
    'Webhook signing secret rotated',
  'ledger.account.opened': 'Ledger account opened',
  'ledger.journal.posted': 'Journal posted',
  'ledger.journal.reverted': 'Journal reverted',
  'onboarding.application.decided': 'Identity application decided',
  'onboarding.application.decision_refused':
    'Refused decision on own application',
  'onboarding.application.saved': 'Identity application saved',
  'onboarding.application.started': 'Identity application started',
  'onboarding.application.submitted': 'Identity application submitted',
  'onboarding.sandbox.outcome_chosen': 'Mock identity check result chosen',
  'orders.order.broker_cancel_sent': 'Cancellation sent to the broker',
  'orders.order.cancel_requested': 'Order cancellation requested',
  'orders.order.cancelled': 'Order cancelled',
  'orders.order.expired': 'Order expired',
  'orders.order.filled': 'Order filled',
  'orders.order.partially_filled': 'Order partly filled',
  'orders.order.placed': 'Order placed',
  'orders.order.rejected': 'Order rejected',
  'orders.order.submitted': 'Order sent to the broker',
  'outbox.event.dead': 'Outbox event marked dead',
  'outbox.event.requeued': 'Outbox event requeued',
  'reconciliation.break.cleared': 'Reconciliation break cleared',
  'reconciliation.break.identified': 'Reconciliation break identified',
  'reconciliation.break.opened': 'Reconciliation break opened',
  'reconciliation.break.resolved': 'Reconciliation break ended',
  'reconciliation.statement.refused': 'Bank statement refused',
  'system.switch.changed': 'System switch changed',
  'transfers.destination.added': 'Withdrawal address added',
  'transfers.destination.removed': 'Withdrawal address removed',
  'transfers.transfer.created': 'Transfer created',
  'transfers.transfer.ended_by_lost_run':
    'Transfer ended as an earlier run decided',
  'transfers.transfer.parked': 'Transfer parked',
  'transfers.transfer.status_unreadable': 'Transfer status could not be read',
  'transfers.transfer.unparked': 'Transfer unparked',
  'transfers.travel_rule.approved': 'Travel Rule record approved',
  'transfers.travel_rule.asked_again': 'Travel Rule record tried again',
  'transfers.travel_rule.rejected': 'Travel Rule record rejected',
  'transfers.travel_rule.review_opened': 'Travel Rule review opened',
} as const satisfies Record<AuditAction, string>

const isKnownAction = (action: string): action is AuditAction =>
  Object.hasOwn(ACTION_WORDS, action)

/**
 * An action in words: transfers.transfer.created is "Transfer created".
 * The database takes any text as an action, so a row from before an
 * action was renamed still reads: its parts become words, without an
 * area that only repeats the thing after it.
 */
export function actionWords(action: string): string {
  if (isKnownAction(action)) return ACTION_WORDS[action]
  const parts = action.split('.').filter(Boolean)
  const [area, thing] = parts
  if (parts.length > 2 && (area === thing || area === `${thing}s`)) {
    parts.shift()
  }
  const words = parts.join(' ').replace(/_+/g, ' ').trim()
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
