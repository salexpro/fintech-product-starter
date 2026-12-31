'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import {
  ASK_LINE,
  ASKED,
  gateWhileAsked,
  SecondPersonNotice,
} from '~components/ops/approvals/SecondPerson'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import type { CustomerOpsAction } from '~domain/customers/ops-gate'
import {
  FREEZE_REASON_LABELS,
  FREEZE_REASONS,
  UNFREEZE_REASON_LABELS,
  UNFREEZE_REASONS,
} from '~domain/customers/freeze'
import { api } from '~lib/api/client'
import { approving } from '~lib/auth/with-step-up'

import { accountApproval, customerLabel, freezeWords } from './customer-words'
import { customerQueryOptions, type OpsCustomer } from './customers-query'

const FREEZE = '/api/ops/v1/customers/{customerId}/freeze'
const UNFREEZE = '/api/ops/v1/customers/{customerId}/unfreeze'

const FREEZE_OPTIONS = FREEZE_REASONS.map((value) => ({
  value,
  label: FREEZE_REASON_LABELS[value],
}))
const UNFREEZE_OPTIONS = UNFREEZE_REASONS.map((value) => ({
  value,
  label: UNFREEZE_REASON_LABELS[value],
}))

/**
 * The one action that fits the account: freeze it, or ask to let it go on.
 * One person freezes, because speed matters, and two let it go on, because
 * money can leave again (ADR 0026). Each asks why, from a fixed list, and for
 * a fresh code that is good for this account and this reason. The rest, from
 * the write to what the person is told, is OpsActions.
 *
 * An action that was used here stays on the page beside the other one,
 * closed, with the answer over it, as on the page of any record.
 */
export function CustomerActions({
  customer,
  headingId,
}: {
  customer: OpsCustomer
  headingId: string
}) {
  const queryClient = useQueryClient()
  const { id: customerId, status, approval, underWay } = customer
  const [used, setUsed] = useState<readonly CustomerOpsAction[]>([])
  const { queryKey } = customerQueryOptions(customerId)
  const path = { customerId }

  const refetch = () => queryClient.refetchQueries({ queryKey })
  const afterChange = async (action: CustomerOpsAction) => {
    // Before the page has the new status, or its button would go at once and
    // take the dialog and the focus with it
    setUsed((before) => [...before, action])
    // The answer has the account and what was under way. The page has more
    await refetch()
  }

  const effects = [
    ...(underWay.transfers ?? []),
    ...(underWay.orders ?? []),
    ...(underWay.conversions ?? []),
  ].map(({ freeze }) => freeze.effect)

  const freeze = opsAction({
    id: 'freeze' satisfies CustomerOpsAction,
    label: 'Freeze',
    description:
      'Freezing the account stops everything that has not left, and signs them out everywhere. One person is enough.',
    gate: customer.actions.freeze,
    operationId: 'freezeCustomer',
    variant: 'outline',
    confirm: {
      title: `Freeze the account of ${customerLabel(customer)}?`,
      description: `Nothing leaves it any more. They are signed out everywhere, and can sign in again to look. ${freezeWords(effects)}`,
      tone: 'danger',
      note: {
        label: 'Why it is frozen',
        placeholder: 'Choose a reason',
        options: FREEZE_OPTIONS,
        missing: 'Choose why it is frozen.',
      },
    },
    send: ({ expectedVersion, note }, header) =>
      approving(
        accountApproval(
          'Freeze an account',
          customer,
          FREEZE_REASON_LABELS[note]
        ),
        api.POST(FREEZE, {
          params: { path, header },
          body: { expectedVersion, reason: note },
        })
      ),
    onDone: () => afterChange('freeze'),
    success:
      'Frozen. Nothing leaves the account any more. What became of each thing under way is below.',
  })

  const unfreeze = opsAction({
    id: 'unfreeze' satisfies CustomerOpsAction,
    label: 'Ask to unfreeze',
    description:
      'Unfreezing takes two people: one asks, and someone else approves. It sends nothing: each payment that was stopped waits for a decision of its own.',
    gate: gateWhileAsked(customer.actions.unfreeze, approval),
    operationId: 'unfreezeCustomer',
    confirm: {
      title: `Ask to unfreeze the account of ${customerLabel(customer)}?`,
      description: `They could send money out again. What was stopped stays stopped. ${ASK_LINE}`,
      note: {
        label: 'Why it can be unfrozen',
        placeholder: 'Choose a reason',
        options: UNFREEZE_OPTIONS,
        missing: 'Choose why it can be unfrozen.',
      },
    },
    send: ({ expectedVersion, note }, header) =>
      approving(
        accountApproval(
          'Ask to unfreeze an account',
          customer,
          UNFREEZE_REASON_LABELS[note]
        ),
        api.POST(UNFREEZE, {
          params: { path, header },
          body: { expectedVersion, reason: note },
        })
      ),
    onDone: () => afterChange('unfreeze'),
    success: ASKED,
    // Never more than asked for: it always takes a second person
    saying: () => ASKED,
  })

  return (
    <div className="flex flex-col gap-4">
      {approval.pending && (
        <SecondPersonNotice approval={approval} what="Unfreezing the account" />
      )}
      <OpsActions
        record={customer}
        refetch={refetch}
        focusOnClose={headingId}
        permission="ops:customers:freeze"
        readOnlyMessage="Your role can look at customers but cannot freeze an account."
        actions={[
          ...(status === 'active' || used.includes('freeze') ? [freeze] : []),
          ...(status === 'restricted' || used.includes('unfreeze')
            ? [unfreeze]
            : []),
        ]}
      />
    </div>
  )
}
