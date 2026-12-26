'use client'

import { useQueryClient } from '@tanstack/react-query'

import {
  ASK_LINE,
  ASKED,
  gateWhileAsked,
  SecondPersonNotice,
} from '~components/ops/approvals/SecondPerson'
import { useMe } from '~components/auth/use-me'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import {
  IDENTITY_RECHECK_LABELS,
  IDENTITY_RECHECKS,
} from '~domain/recovery/second-factor'
import { SECOND_FACTOR_REMOVE_PERMISSION } from '~domain/recovery/second-factor-gate'
import { api } from '~lib/api/client'
import { approving } from '~lib/auth/with-step-up'

import { accountApproval, customerLabel } from './customer-words'
import { customerQueryOptions, type OpsCustomer } from './customers-query'

const REMOVE = '/api/ops/v1/customers/{customerId}/second-factor/remove'

const CHECKS = IDENTITY_RECHECKS.map((value) => ({
  value,
  label: IDENTITY_RECHECK_LABELS[value],
}))

/**
 * For a customer who has neither the phone nor a backup code: ask to take
 * the second factor away, once staff know that it is them. Always two people
 * (src/domain/recovery). It stands under the fact it is about, in the card of
 * the customer, and leaves the card of the account to the freeze. Only there
 * for a role that may ask, and for a customer who has a second factor.
 */
export function SecondFactorAction({
  customer,
  headingId,
}: {
  customer: OpsCustomer
  headingId: string
}) {
  const queryClient = useQueryClient()
  const { id: customerId, secondFactor, user } = customer
  const { approval, actions } = secondFactor
  const { queryKey } = customerQueryOptions(customerId)
  const refetch = () => queryClient.refetchQueries({ queryKey })
  const { data: me } = useMe()
  if (!me?.permissions.includes(SECOND_FACTOR_REMOVE_PERMISSION)) return null
  if (!user.secondFactor && !approval.pending) return null

  return (
    <div className="flex flex-col gap-4">
      {approval.pending && (
        <SecondPersonNotice
          approval={approval}
          what="Taking the second factor away"
        />
      )}
      <OpsActions
        record={customer}
        refetch={refetch}
        focusOnClose={headingId}
        permission={SECOND_FACTOR_REMOVE_PERMISSION}
        actions={[
          opsAction({
            id: 'second-factor',
            label: 'Take the second factor away',
            size: 'sm',
            gate: gateWhileAsked(actions.remove, approval),
            operationId: 'removeSecondFactor',
            variant: 'outline',
            confirm: {
              title: `Ask to take the second factor of ${customerLabel(customer)} away?`,
              description: `For somebody who has lost the phone and the backup codes. The app, the passkeys and the codes stop working, and every session ends. ${ASK_LINE}`,
              confirmLabel: 'Ask',
              note: {
                label: 'How you know that it is them',
                placeholder: 'Choose what was checked',
                options: CHECKS,
                missing: 'Choose how you know that it is them.',
              },
            },
            send: ({ expectedVersion, note }, header) =>
              approving(
                accountApproval(
                  'Ask to take a second factor away',
                  customer,
                  IDENTITY_RECHECK_LABELS[note]
                ),
                api.POST(REMOVE, {
                  params: { path: { customerId }, header },
                  body: { expectedVersion, checked: note },
                })
              ),
            success: ASKED,
            saying: () => ASKED,
          }),
        ]}
      />
    </div>
  )
}
