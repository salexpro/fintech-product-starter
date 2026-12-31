import { approvalCopy } from '~domain/approvals/copy'
import {
  HOLD_RELEASE_NOTE_LABELS,
  type HoldReleaseNote,
} from '~domain/compliance/holds'
import { moneyInWords } from '~components/ops/format'
import type { StepUpApproval } from '~lib/auth/step-up-ui'

import {
  COUNTERPARTY_KIND_LABELS,
  type DeclaredWallet,
  type Hold,
} from './holds-query'

/** The amount of a hold in a sentence: "$6,000.00", "250.00 ACUSD". */
export const holdMoney = ({ asset, amount }: Pick<Hold, 'asset' | 'amount'>) =>
  moneyInWords(amount, asset)

/** Whose money it is, as the page names them: the business, or the person. */
export const holdCustomer = ({ customer }: Pick<Hold, 'customer'>): string =>
  customer.businessName ?? customer.name ?? customer.email ?? 'Unknown'

/** The other side of the movement, as much of it as ops is shown. */
const otherSide = ({ counterparty }: Pick<Hold, 'counterparty'>): string =>
  counterparty
    ? `${COUNTERPARTY_KIND_LABELS[counterparty.kind]} ${counterparty.reference}`
    : 'Not named'

const possessive = (name: string) =>
  name.endsWith('s') ? `${name}'` : `${name}'s`

/**
 * Whose wallet the money goes to, as the customer said when they added the
 * address: "Jordan Lee's own account at Harbor Demo Exchange".
 */
export function declaredWords(
  { heldBy, providerName, recipient, recipientName }: DeclaredWallet,
  customerName: string | null
): string {
  const whose =
    recipient === 'self'
      ? `${possessive(customerName ?? 'The customer')} own`
      : possessive(recipientName ?? 'Another person')
  return heldBy === 'self_hosted'
    ? `${whose} wallet`
    : `${whose} account at ${providerName ?? 'another provider'}`
}

/** Who the money comes from and where it goes, as labelled facts. */
export function holdFacts(hold: Hold): { label: string; value: string }[] {
  const customer = { label: 'Customer', value: holdCustomer(hold) }
  return hold.direction === 'out'
    ? [customer, { label: 'To', value: otherSide(hold) }]
    : [
        { label: 'From', value: otherSide(hold) },
        { label: 'To the balance of', value: customer.value },
      ]
}

/** What releasing a hold does, in the words a second person is shown. */
export const releaseEffect = (hold: Pick<Hold, 'direction'>): string =>
  approvalCopy({
    action: 'hold.release',
    payload: { direction: hold.direction },
  }).effect

/**
 * What a code for this release is for: how much, whose and where it goes,
 * and why. The code is good for these and nothing else.
 */
export function releaseApproval(
  hold: Hold,
  note: HoldReleaseNote
): StepUpApproval {
  const asks = hold.approval.needed
  return {
    title: `${asks ? 'Ask to release' : 'Release'} ${holdMoney(hold)}`,
    facts: [
      ...holdFacts(hold),
      { label: 'Why', value: HOLD_RELEASE_NOTE_LABELS[note] },
    ],
  }
}
