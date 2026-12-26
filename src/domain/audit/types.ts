/**
 * The vocabulary of the audit log. The actor types, severities and
 * triggers are also CHECKs in the database, so a row cannot carry one
 * the code does not know. Actions and entity types have no CHECK: the
 * database takes any text, and only these types keep the code to the
 * lists below.
 */

/** Who did it. */
export const AUDIT_ACTOR_TYPES = [
  /** A customer, through the product. */
  'user',
  /** A member of staff, through the ops console. */
  'operator',
  /** An API key acting for a partner. */
  'api_key',
  /** The platform itself: a worker, a schedule, a migration. */
  'system',
] as const
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number]

/** How much attention a row deserves when someone reviews the log. */
export const AUDIT_SEVERITIES = [
  'info',
  'low',
  'medium',
  'high',
  'critical',
] as const
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number]

/** What set the change in motion. */
export const AUDIT_TRIGGERS = [
  /** A request to the API. */
  'api',
  /** A person acting by hand, outside the normal flow. */
  'manual',
  /** A callback from a provider. */
  'webhook',
  /** A scheduled job. */
  'schedule',
  /** Background work that follows from an earlier change. */
  'system',
] as const
export type AuditTrigger = (typeof AUDIT_TRIGGERS)[number]

/**
 * What was done, as `area.thing.verb`. Each feature adds its actions
 * here, so the full list of audited operations is in one place.
 */
export const AUDIT_ACTIONS = [
  'alerts.alert.taken',
  'approvals.request.approved',
  'approvals.request.declined',
  'approvals.request.filed',
  'approvals.request.lapsed',
  'approvals.request.withdrawn',
  'auth.account.recovered',
  'auth.authenticator.added',
  'auth.backup_codes.made',
  'auth.passkey.added',
  'auth.passkey.removed',
  'auth.passkey.renamed',
  'auth.password_link.sent',
  'auth.recovery.failed',
  'auth.sessions.revoked',
  'auth.step_up.bypassed',
  'auth.step_up.failed',
  'auth.step_up.verified',
  'authz.roles.changed',
  'business.application.decided',
  'business.application.decision_refused',
  'business.application.saved',
  'business.application.started',
  'business.application.submitted',
  'compliance.hold.opened',
  'compliance.hold.rejected',
  'compliance.hold.released',
  'conversions.conversion.confirmed',
  'conversions.conversion.ended_by_lost_run',
  'conversions.conversion.failed',
  'conversions.conversion.polling_restarted',
  'conversions.conversion.requested',
  'conversions.conversion.submitted',
  'customers.customer.kind_changed',
  'customers.customer.level_changed',
  'customers.customer.status_changed',
  'customers.customer.verified',
  'customers.customer.viewed',
  'integrations.api_key.created',
  'integrations.api_key.revoked',
  'integrations.api_key.rotated',
  'integrations.webhook_delivery.sent_again',
  'integrations.webhook_endpoint.created',
  'integrations.webhook_endpoint.paused',
  'integrations.webhook_endpoint.resumed',
  'integrations.webhook_endpoint.secret_rotated',
  'ledger.account.opened',
  'ledger.journal.posted',
  'ledger.journal.reverted',
  'onboarding.application.decided',
  'onboarding.application.decision_refused',
  'onboarding.application.saved',
  'onboarding.application.started',
  'onboarding.application.submitted',
  'onboarding.sandbox.outcome_chosen',
  'orders.order.broker_cancel_sent',
  'orders.order.cancel_requested',
  'orders.order.cancelled',
  'orders.order.expired',
  'orders.order.filled',
  'orders.order.partially_filled',
  'orders.order.placed',
  'orders.order.rejected',
  'orders.order.submitted',
  'outbox.event.dead',
  'outbox.event.requeued',
  'reconciliation.break.cleared',
  'reconciliation.break.identified',
  'reconciliation.break.opened',
  'reconciliation.break.resolved',
  'reconciliation.statement.refused',
  'system.switch.changed',
  'transfers.destination.added',
  'transfers.destination.removed',
  'transfers.transfer.created',
  'transfers.transfer.ended_by_lost_run',
  'transfers.transfer.parked',
  'transfers.transfer.status_unreadable',
  'transfers.transfer.unparked',
  'transfers.travel_rule.approved',
  'transfers.travel_rule.asked_again',
  'transfers.travel_rule.rejected',
  'transfers.travel_rule.review_opened',
] as const
export type AuditAction = (typeof AUDIT_ACTIONS)[number]

/** The kind of record the action touched. */
export const AUDIT_ENTITY_TYPES = [
  'alert',
  'api_key',
  'api_operation',
  'approval_request',
  'conversion',
  'customer',
  'kyb_application',
  'kyc_application',
  'ledger_account',
  'ledger_journal',
  'order',
  'outbox_event',
  'passkey',
  'recon_break',
  'recon_source',
  'screening_hold',
  'step_up_grant',
  'system_switch',
  'transfer',
  'user',
  'webhook_delivery',
  'webhook_endpoint',
  'withdrawal_destination',
] as const
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number]

export interface AuditEntry {
  actor: { type: AuditActorType; id?: string }
  action: AuditAction
  entity: { type: AuditEntityType; id: string }
  /** Defaults to `info`. */
  severity?: AuditSeverity
  trigger: AuditTrigger
  /** Ties the row to a request and its log lines. */
  requestId?: string
  /** The record before and after, or just the fields that changed. */
  before?: unknown
  after?: unknown
}
