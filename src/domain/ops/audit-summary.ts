import type { Json } from '../shared/json'

/**
 * What a detail screen of the ops console shows of an audit row's
 * `before` and `after`: a few named fields, side by side, and nothing
 * else.
 *
 * Secrets are redacted before a row is written (src/domain/audit), but
 * a row can still hold more than a screen should show: what a provider
 * answered, an error with the statement that failed, the answers of an
 * identity application. So the summary is an allow list. A field shows
 * only when its name is listed here and its value is plain: text, a
 * number, true or false, or a list of those. A nested object never
 * shows, whatever its name.
 *
 * Amounts kept as minor units, such as `quantity` or `lockedAmount`,
 * are left out as well: without their asset's scale they read wrong.
 * `amount` is listed because the flows write it as a decimal string.
 *
 * Add a field here when a screen needs it and its value is safe to
 * show to every role that reads the audit log.
 */
export const AUDIT_SUMMARY_FIELDS = {
  state: 'State',
  status: 'Status',
  level: 'Level',
  reason: 'Reason',
  note: 'Note',
  outcome: 'Outcome',
  value: 'Value',
  roles: 'Roles',
  kind: 'Kind',
  rail: 'Rail',
  direction: 'Direction',
  side: 'Side',
  symbol: 'Symbol',
  type: 'Type',
  asset: 'Asset',
  amount: 'Amount',
  requestedBy: 'Asked for by',
  approvalId: 'Approval request',
  request: 'Asked for',
  scope: 'Scope',
  method: 'Method',
  singleUse: 'Single use',
  retryAllowed: 'Can try again',
  parkedFrom: 'State before parking',
  customerFreezes: 'Freezes of the account',
  aggregateType: 'Record type',
  aggregateId: 'Record',
  attempts: 'Attempts',
  revoked: 'Sessions ended',
  customerId: 'Customer',
  keyName: 'Key',
  passkeyName: 'Passkey',
  prefix: 'Prefix',
  scopes: 'Scopes',
  overlap: 'Old secret',
  host: 'Host',
  eventTypes: 'Events',
  check: 'Check',
  subject: 'Subject',
  takenBy: 'Taken by',
} as const satisfies Record<string, string>

export type AuditSummaryField = keyof typeof AUDIT_SUMMARY_FIELDS

/** One field of a row, before and after. Null where the row has none. */
export interface AuditChange {
  field: AuditSummaryField
  label: string
  before: string | null
  after: string | null
}

/** The fields that hold the user id of somebody besides who acted. */
const PERSON_FIELDS: ReadonlySet<AuditSummaryField> = new Set([
  'requestedBy',
  'takenBy',
])

/**
 * The user ids the changes of a row hold, so that a screen can say who they
 * are: a row keeps ids, and a person reads names.
 */
export const peopleIn = (changes: readonly AuditChange[]): string[] => [
  ...new Set(
    changes
      .filter(({ field }) => PERSON_FIELDS.has(field))
      .flatMap(({ before, after }) => [before, after])
      .filter((id) => id !== null)
  ),
]

/** The longest text a summary shows of one value. */
const MAX_TEXT = 120

/** The fields of a side of the row, or none when it is not an object. */
const fieldsOf = (value: Json | null | undefined): { [key: string]: Json } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value
    : {}

/** The value as text, null for null, or undefined when it is not plain. */
function plainText(value: Json): string | null | undefined {
  if (value === null) return null
  if (typeof value === 'string') {
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}...` : value
  }
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  // A list of plain values reads as one line. Anything deeper is left out.
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      typeof item === 'object' && item !== null ? undefined : plainText(item)
    )
    if (items.some((item) => item === undefined)) return undefined
    return plainText(items.map((item) => item ?? 'None').join(', '))
  }
  return undefined
}

/**
 * The fields of an audit row's `before` and `after` that are safe to
 * show, in the order of AUDIT_SUMMARY_FIELDS. A field shows when either
 * side has it, and is left out whole when either side holds more than a
 * plain value under its name.
 */
export function auditChanges(
  before: Json | null | undefined,
  after: Json | null | undefined
): AuditChange[] {
  const from = fieldsOf(before)
  const to = fieldsOf(after)

  return (Object.keys(AUDIT_SUMMARY_FIELDS) as AuditSummaryField[]).flatMap(
    (field): AuditChange[] => {
      const had = Object.hasOwn(from, field)
      const has = Object.hasOwn(to, field)
      if (!had && !has) return []
      const was = had ? plainText(from[field]) : null
      const is = has ? plainText(to[field]) : null
      if (was === undefined || is === undefined) return []
      return [
        { field, label: AUDIT_SUMMARY_FIELDS[field], before: was, after: is },
      ]
    }
  )
}
