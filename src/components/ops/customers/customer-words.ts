import { formatTime } from '~components/ops/format'
import type { FreezeEffect } from '~domain/customers/under-way'
import { ACTIONS, type Action } from '~domain/eligibility/capabilities'
import type { StepUpApproval } from '~lib/auth/step-up-ui'

import type { OpsCustomer } from './customers-query'

/** What the page of a customer says of them, in sentences. */

/** "deposit, trade and convert". */
function listed(words: readonly string[]): string {
  const last = words.at(-1) ?? ''
  return words.length > 1
    ? `${words.slice(0, -1).join(', ')} and ${last}`
    : last
}

const lowerFirst = (words: string) =>
  words.charAt(0).toLowerCase() + words.slice(1)

/** What to call them: their name, or else how they sign in. */
export const customerLabel = ({
  name,
  email,
  id,
}: Pick<OpsCustomer, 'name' | 'email' | 'id'>): string => name ?? email ?? id

/**
 * What they may do now by the rules their own app asks, and why not the
 * rest: "They can deposit, trade and convert. They cannot withdraw: no
 * authenticator app is set up."
 */
export function mayDo(capabilities: OpsCustomer['capabilities']): string {
  const open: Action[] = []
  const closed = new Map<string, Action[]>()
  for (const action of ACTIONS) {
    const answer = capabilities[action]
    if (answer.allowed) open.push(action)
    else closed.set(answer.label, [...(closed.get(answer.label) ?? []), action])
  }
  const refusals = [...closed].map(([why, actions]) =>
    actions.length === ACTIONS.length
      ? `They can move nothing: ${lowerFirst(why)}.`
      : `They cannot ${listed(actions)}: ${lowerFirst(why)}.`
  )
  return [
    ...(open.length > 0 ? [`They can ${listed(open)}.`] : []),
    ...refusals,
  ].join(' ')
}

/** Where the account stands and why, under the name. */
export function standingOf({
  status,
  frozen,
  capabilities,
}: Pick<OpsCustomer, 'status' | 'frozen' | 'capabilities'>): string {
  if (status === 'closed') {
    return 'The account is closed, and it stays closed. They can look at it and move nothing.'
  }
  if (status === 'active') return mayDo(capabilities)
  const by = frozen?.by ? (frozen.by.name ?? frozen.by.id) : 'the platform'
  return [
    frozen
      ? `Frozen by ${by} on ${formatTime(frozen.at)}.`
      : 'The account is frozen.',
    frozen?.reasonLabel && `${frozen.reasonLabel}.`,
    'They can look at everything and move nothing.',
  ]
    .filter(Boolean)
    .join(' ')
}

const counted = (count: number, one: string, many: string) =>
  count === 1 ? one : `${String(count)} ${many}`

/**
 * What a freeze does to all that is under way, for the person about to
 * press it: how much of it stops, and what is too late to stop.
 */
export function freezeWords(effects: readonly FreezeEffect[]): string {
  const of = (effect: FreezeEffect) =>
    effects.filter((each) => each === effect).length
  if (effects.length === 0) return 'Nothing is under way.'
  return [
    of('stops') > 0 &&
      `${counted(of('stops'), 'One thing under way stops', 'things under way stop')}.`,
    of('unknown') > 0 &&
      `${counted(of('unknown'), 'One may have left already', 'may have left already')}: ask the provider.`,
    of('left') > 0 &&
      `${counted(of('left'), 'One has left', 'have left')} and cannot be called back.`,
    of('stays') > 0 &&
      `${counted(of('stays'), 'One ends in the account and stays', 'end in the account and stay')} there.`,
  ]
    .filter(Boolean)
    .join(' ')
}

/** What a code about an account is for: whose it is, and why. */
export const accountApproval = (
  title: string,
  customer: Pick<OpsCustomer, 'name' | 'email' | 'id'>,
  why: string
): StepUpApproval => ({
  title,
  facts: [
    { label: 'Customer', value: customerLabel(customer) },
    // Two people can have one name, and nobody shares an address
    ...(customer.name && customer.email
      ? [{ label: 'Email', value: customer.email }]
      : []),
    { label: 'Why', value: why },
  ],
})
