import { ROLE_LABELS, type Role } from '../authz/roles'
import { HOLD_RELEASE_NOTE_LABELS } from '../compliance/holds'
import { LEVEL_NOTE_LABELS } from '../limits/level-gate'
import { LEVEL_LABELS, LEVEL_LIMITS } from '../limits/levels'
import { parseDecimal } from '../money/decimal'
import { outOfDollars } from '../money/dollars'
import { formatMoney } from '../money/format'
import { isTakeover, UNFREEZE_REASON_LABELS } from '../customers/freeze'
import { IDENTITY_RECHECK_LABELS } from '../recovery/second-factor'
import {
  exitEffectOf,
  exitLabelOf,
  exitLineOf,
  PROVIDER_MAY_HAVE_WARNING,
  TRANSFER_RESOLVE_NOTE_LABELS,
} from '../transfers/ops-gate'
import { TRAVEL_RULE_NOTE_LABELS } from '../travel-rule/ops-gate'
import { ALONE_WINDOW_HOURS } from './policy'
import type { AddedUp, ApprovalAsk } from './request'

/** What was asked for, in words for the person who decides. */
export interface ApprovalCopy {
  /** The action in a few words. */
  title: string
  /** What approving does. */
  effect: string
  /** Why it was asked for, when the action takes a note. */
  note: string | null
  /** What can go wrong, when the record says so. */
  warning: string | null
  /** Why it takes two people, when its own amount would take one. */
  because: string | null
}

const listOf = (roles: readonly Role[]) =>
  roles.length > 0
    ? roles.map((role) => ROLE_LABELS[role]).join(', ')
    : 'no role'

const becauseOf = ({ alone }: AddedUp): string | null =>
  alone === undefined
    ? null
    : `On its own this takes one person. Whoever asked had released or resolved ${formatMoney(parseDecimal(alone, 2), 'USD')} for this customer in the ${ALONE_WINDOW_HOURS} hours before.`

const usd = (sum: bigint) => formatMoney(outOfDollars('USD', sum), 'USD')

export function approvalCopy(ask: ApprovalAsk): ApprovalCopy {
  switch (ask.action) {
    case 'hold.release':
      return {
        title: 'Release a hold',
        effect:
          ask.payload.direction === 'out'
            ? 'The hold is released and the withdrawal goes on to its next step. The money can then leave the platform.'
            : 'The hold is released and the deposit goes on to its next step. The money can then reach the balance of the customer.',
        note: ask.payload.note
          ? HOLD_RELEASE_NOTE_LABELS[ask.payload.note]
          : 'Asked for before a release needed a reason',
        warning: null,
        because: becauseOf(ask.payload),
      }
    case 'transfer.resolve': {
      const { kind, parkedFrom, to, note, reason, providerMayHave, freezes } =
        ask.payload
      const frozenSince = freezes && freezes.before !== freezes.after
      return {
        title: `${exitLabelOf(parkedFrom, to)}: a parked ${kind}`,
        effect: exitLineOf(kind, parkedFrom, to, { reason, frozenSince }),
        note: TRANSFER_RESOLVE_NOTE_LABELS[note],
        warning:
          providerMayHave && exitEffectOf(parkedFrom, to) === 'fail'
            ? PROVIDER_MAY_HAVE_WARNING
            : null,
        because: becauseOf(ask.payload),
      }
    }
    case 'travel_rule.approve':
      return {
        title: 'Approve a Travel Rule record',
        effect:
          'The record is approved and the send goes on to the custodian. The money can then leave the platform.',
        note: TRAVEL_RULE_NOTE_LABELS[ask.payload.note],
        warning: null,
        because: becauseOf(ask.payload),
      }
    case 'role.grant':
      return {
        title: 'Give a staff role',
        effect: `The roles change from ${listOf(ask.payload.before)} to ${listOf(ask.payload.after)}.`,
        note: null,
        warning: null,
        because: null,
      }
    case 'level.raise': {
      const { before, after, note } = ask.payload
      const { day, month } = LEVEL_LIMITS[after].withdrawal
      return {
        title: 'Raise the limits of a customer',
        effect: `The level changes from ${LEVEL_LABELS[before]} to ${LEVEL_LABELS[after]}. Up to ${usd(day)} may then leave in 24 hours, and ${usd(month)} in 30 days.`,
        note: LEVEL_NOTE_LABELS[note],
        warning: null,
        because: null,
      }
    }
    case 'customer.unfreeze':
      return {
        title: 'Let a frozen account go on',
        effect:
          'The account is active again, and the customer can send money out. What was stopped stays stopped: each payment waits for a decision of its own.',
        note: UNFREEZE_REASON_LABELS[ask.payload.reason],
        warning: isTakeover(ask.payload.frozenFor)
          ? 'It was frozen because somebody else may have been in it. Ask how it is sure that only the customer can sign in now.'
          : null,
        because: null,
      }
    case 'second_factor.remove':
      return {
        title: 'Take a second factor away',
        effect:
          'The authenticator app, the passkeys and the backup codes of the customer stop working, and every session ends. They sign in with their password alone and set up a new app. Nothing leaves the account for a while after that.',
        note: IDENTITY_RECHECK_LABELS[ask.payload.checked],
        warning:
          'Whoever has the password can then get in. Ask how it is sure that this is the customer.',
        because: null,
      }
  }
}
