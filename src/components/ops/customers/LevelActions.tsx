'use client'

import { useQueryClient } from '@tanstack/react-query'

import {
  ASK_LINE,
  gateWhileAsked,
  sayingAsked,
  SecondPersonNotice,
} from '~components/ops/approvals/SecondPerson'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { levelWords } from '~domain/limits/copy'
import {
  LEVEL_CHANGE_PERMISSION,
  LEVEL_NOTE_LABELS,
  levelNotesFor,
} from '~domain/limits/level-gate'
import {
  LEVEL_LABELS,
  LIMIT_LEVELS,
  type LimitLevel,
} from '~domain/limits/levels'
import { api } from '~lib/api/client'
import { approving } from '~lib/auth/with-step-up'

import { customerQueryOptions } from './customers-query'
import { customerLimitsQueryOptions, type CustomerLimits } from './limits-query'

const LEVEL = '/api/ops/v1/customers/{customerId}/level'

/**
 * A button for each level. The one the customer is on is closed and says so.
 * Each asks why, from a fixed list, and a fresh code before anything is
 * sent. While two people are asked for, the highest level is only asked for
 * here, and someone else approves it. The rest is OpsActions.
 */
export function LevelActions({
  limits,
  customerName,
  headingId,
}: {
  limits: CustomerLimits
  /** For the window that asks for the code: whose limits these are. */
  customerName: string
  headingId: string
}) {
  const queryClient = useQueryClient()
  const { customerId, level, approval } = limits
  const { queryKey } = customerLimitsQueryOptions(customerId)

  const afterChange = async (changed: CustomerLimits) => {
    queryClient.setQueryData(queryKey, changed)
    // The page around this card has the change in its trail
    await queryClient.refetchQueries({
      queryKey: customerQueryOptions(customerId).queryKey,
      type: 'active',
    })
  }

  const actionFor = (to: LimitLevel) => {
    const label = LEVEL_LABELS[to]
    const isAsked = to === 'raised' && approval.needed
    const gate = limits.actions[to]
    return opsAction({
      id: to,
      label: isAsked ? `Ask for ${label}` : `Set to ${label}`,
      gate: isAsked ? gateWhileAsked(gate, approval) : gate,
      operationId: 'changeCustomerLevel',
      variant: 'outline',
      // The page they are on is about freezing the account
      size: 'sm',
      confirm: {
        title: isAsked ? `Ask for ${label}?` : `Set to ${label}?`,
        description: [
          levelWords(to),
          'It counts from the next deposit or withdrawal on.',
          ...(isAsked ? [ASK_LINE] : []),
        ].join(' '),
        note: {
          label: 'Why the level changes',
          placeholder: 'Choose a reason',
          options: levelNotesFor(level, to).map((value) => ({
            value,
            label: LEVEL_NOTE_LABELS[value],
          })),
          missing: 'Choose why the level changes.',
        },
      },
      send: async (body, header) => {
        const { data } = await approving(
          {
            title: isAsked ? `Ask for ${label}` : `Set to ${label}`,
            facts: [
              { label: 'Customer', value: customerName },
              { label: 'Why', value: LEVEL_NOTE_LABELS[body.note] },
            ],
          },
          api.POST(LEVEL, {
            params: { path: { customerId }, header },
            body: { ...body, to },
          })
        )
        // A failure is thrown by the client, so an answer is here
        if (!data) throw new Error('No answer')
        return data
      },
      onDone: afterChange,
      success: `Set to ${label}.`,
      saying: sayingAsked,
    })
  }

  return (
    <div className="flex flex-col gap-4">
      {approval.pending ? (
        <SecondPersonNotice approval={approval} what="Raising the limits" />
      ) : (
        approval.needed &&
        limits.actions.raised.allowed && (
          <p className="text-body-sm text-fg-muted">
            {LEVEL_LABELS.raised} takes two people: one asks, and someone else
            approves.
          </p>
        )
      )}
      <OpsActions
        record={{ id: customerId, version: limits.version }}
        refetch={() => queryClient.refetchQueries({ queryKey })}
        focusOnClose={headingId}
        permission={LEVEL_CHANGE_PERMISSION}
        readOnlyMessage="Your role can look at limits but cannot change them."
        actions={LIMIT_LEVELS.map(actionFor)}
      />
    </div>
  )
}
