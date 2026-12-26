import type { ReactNode } from 'react'

import { AmountDisplay, ShortId } from '@acme/ui'
import { Code } from '~components/ops/Code'
import { amountDisplayOf } from '~components/ops/format'
import { CustomerName } from '~components/ops/list-parts'
import { aggregateLabel } from '~components/ops/outbox/outbox-query'
import type { ApprovalAction } from '~domain/approvals/request'
import { ROLE_LABELS } from '~domain/authz/roles'
import {
  API_KEY_SCOPE_LABELS,
  SECRET_OVERLAP_LABELS,
} from '~domain/integrations/api-keys'
import { WEBHOOK_EVENT_LABELS } from '~domain/integrations/webhooks'
import type { AuditChange, AuditSummaryField } from '~domain/ops/audit-summary'
import { eventTypeWords } from '~domain/outbox/words'
import { BREAK_TYPE_LABELS } from '~domain/reconciliation/break'
import { STEP_UP_SCOPE_LABELS, type StepUpMethod } from '~domain/step-up/policy'

import { InWords } from './parts'
import { plainWords, reasonInWords } from './reason-words'

/**
 * What an audit row says of one field, in words. The log keeps codes, since
 * a code can be counted and a sentence cannot. A person reads this.
 */

const REQUEST_LABELS: Record<ApprovalAction, string> = {
  'hold.release': 'Release a hold',
  'transfer.resolve': 'End a parked transfer',
  'travel_rule.approve': 'Approve a Travel Rule record',
  'role.grant': 'Give a staff role',
  'level.raise': 'Raise the limits of a customer',
  'customer.unfreeze': 'Let a frozen account go on',
  'second_factor.remove': 'Take a second factor away',
}

const METHOD_LABELS: Record<StepUpMethod, string> = {
  totp: 'Code from an authenticator app',
  provider: 'Checked by the sign-in provider',
  passkey: 'Passkey',
}

/** The words of the codes that only mean something in their field. */
const LABELS: Partial<
  Record<AuditSummaryField, Readonly<Record<string, string>>>
> = {
  rail: { bank: 'By bank', chain: 'On chain' },
  direction: {
    in: 'Coming in',
    out: 'Going out',
    mint: 'Dollars to ACUSD',
    burn: 'ACUSD to dollars',
  },
  request: REQUEST_LABELS,
  method: METHOD_LABELS,
  roles: ROLE_LABELS,
  scopes: API_KEY_SCOPE_LABELS,
  overlap: SECRET_OVERLAP_LABELS,
  eventTypes: WEBHOOK_EVENT_LABELS,
  type: BREAK_TYPE_LABELS,
  // The status of an account, as its page says it
  status: { restricted: 'Frozen' },
  // A switch is on or off
  value: { Yes: 'On', No: 'Off' },
}

/** Fields that hold an id of a record. */
const IDS: ReadonlySet<string> = new Set<AuditSummaryField>([
  'customerId',
  'aggregateId',
  'approvalId',
])

/** Fields that hold a name or a number somebody chose: shown as they are. */
const AS_IT_IS: ReadonlySet<string> = new Set<AuditSummaryField>([
  'symbol',
  'asset',
  'amount',
  'attempts',
  'revoked',
  'keyName',
  'passkeyName',
  'prefix',
  'host',
])

/** Fields whose code is shown beside its words. */
const SHOWN_WITH_CODE: ReadonlySet<string> = new Set<AuditSummaryField>([
  'reason',
  'note',
  'scope',
  'requestedBy',
  'takenBy',
])

const SCOPE_LABELS: Readonly<Record<string, string>> = STEP_UP_SCOPE_LABELS

const scopeInWords = (scope: string) => {
  const words = Object.hasOwn(SCOPE_LABELS, scope) ? SCOPE_LABELS[scope] : scope
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The names of the people a page knows, by their user id. */
export const namesOf = (
  people: readonly { id: string | null; name: string | null }[]
): ReadonlyMap<string, string> =>
  new Map(
    people.flatMap(({ id, name }) => (id && name ? [[id, name] as const] : []))
  )

type Change = Pick<AuditChange, 'field' | 'before' | 'after'>

/**
 * The changes worth a line: not those with nothing on either side, and not
 * the asset of an amount, which says itself what it is in.
 */
export function shownChanges<Shown extends Change>(all: readonly Shown[]) {
  const asset = all.find(({ field }) => field === 'asset')
  const amount = all.some(({ field }) => field === 'amount')
  return {
    asset,
    changes: all.filter(
      ({ field, before, after }) =>
        (before !== null || after !== null) && !(amount && field === 'asset')
    ),
  }
}

const lookUp = (field: AuditSummaryField, code: string) => {
  const labels = LABELS[field]
  return labels && Object.hasOwn(labels, code) ? labels[code] : null
}

/** The value in words, for a field whose codes have them. */
function wordsOf(field: AuditSummaryField, value: string): string | null {
  if (AS_IT_IS.has(field) || IDS.has(field) || SHOWN_WITH_CODE.has(field)) {
    return null
  }
  if (field === 'type' && value.includes('.')) return null
  if (field === 'aggregateType') return aggregateLabel(value)
  return value
    .split(', ')
    .map((part) => lookUp(field, part) ?? plainWords(part))
    .join(', ')
}

/** One value of a field. Nothing for none. */
export function ChangeValue({
  field,
  value,
  asset,
  names,
}: {
  field: AuditSummaryField
  value: string | null
  /** What an amount of the same row is in. */
  asset?: string | null
  /** The people the page knows by name. */
  names?: ReadonlyMap<string, string>
}): ReactNode {
  if (value === null || value === '') return null
  const words = wordsOf(field, value)
  if (words !== null) return words
  if (field === 'amount' && asset) {
    return <AmountDisplay value={value} {...amountDisplayOf(asset)} />
  }
  if (field === 'customerId') return <CustomerName id={value} name={null} />
  if (IDS.has(field)) return <ShortId value={value} label="id" />
  switch (field) {
    case 'reason':
    case 'note':
      return <InWords words={reasonInWords(value)} code={value} />
    case 'scope':
      return <InWords words={scopeInWords(value)} code={value} />
    // Dotted, so the type of an event
    case 'type':
      return <InWords words={eventTypeWords(value)} code={value} />
    case 'requestedBy':
    case 'takenBy':
      return names?.get(value) ?? <Code className="text-caption">{value}</Code>
    default:
      return value
  }
}

const lowerFirst = (words: string) =>
  words.charAt(0).toLowerCase() + words.slice(1)

/**
 * One field before and after: "Settled to parked". A first value, or one that
 * did not change, stands alone.
 */
export function ChangeInWords({
  change: { field, before, after },
  asset,
  names,
}: {
  change: Change
  asset?: string | null
  names?: ReadonlyMap<string, string>
}) {
  const known = { field, asset, names }
  if (before === null || before === after) {
    return <ChangeValue {...known} value={after} />
  }
  const words = after === null ? 'nothing' : wordsOf(field, after)
  return (
    <>
      <ChangeValue {...known} value={before} /> to{' '}
      {words === null ? (
        <ChangeValue {...known} value={after} />
      ) : (
        lowerFirst(words)
      )}
    </>
  )
}
