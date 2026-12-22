'use client'

import { useQueryClient } from '@tanstack/react-query'

import { AmountDisplay } from '@acme/ui'
import { useMe } from '~components/auth/use-me'
import { amountDisplayOf } from '~components/ops/holds/holds-query'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { APPROVAL_GATE_MESSAGES } from '~domain/approvals/gate'
import { api } from '~lib/api/client'

import { approvalQueryOptions, type Approval } from './approvals-query'

const PATH = '/api/ops/v1/approvals/{approvalId}'

const answerOf = (data: Approval | undefined) => {
  // A failure is thrown by the client, so an answer is here
  if (!data) throw new Error('No answer')
  return data
}

/**
 * Approve and Decline for one request. The person who asked sees
 * Withdraw instead of Decline, and Approve closed with the reason. An
 * approval says once more what it does, and asks for a fresh code.
 */
export function ApprovalActions({
  approval,
  headingId,
}: {
  approval: Approval
  headingId: string
}) {
  const queryClient = useQueryClient()
  const me = useMe()
  const mine = me.data?.user.id === approval.requestedBy.id
  const detail = approvalQueryOptions(approval.id)
  const path = { approvalId: approval.id }

  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const afterDecision = async (decided: Approval) => {
    queryClient.setQueryData(detail.queryKey, decided)
    // An approval changes its record, the lists and the counts: all that
    // is kept of the console is read again when it is next shown
    await queryClient.invalidateQueries({ refetchType: 'none' })
  }
  const staleMessage = () => {
    const fresh = queryClient.getQueryData<Approval>(detail.queryKey)
    return fresh && fresh.state !== 'pending'
      ? `This request was ${fresh.state} while you were looking at it. The latest version is shown now. There is nothing left to decide.`
      : undefined
  }

  return (
    <OpsActions
      record={approval}
      refetch={refetch}
      staleMessage={staleMessage}
      focusOnClose={headingId}
      permission="ops:approvals:decide"
      readOnlyMessage={APPROVAL_GATE_MESSAGES.APPROVAL_DECIDE_NOT_PERMITTED}
      actions={[
        opsAction({
          id: 'approve',
          label: 'Approve',
          gate: approval.actions.approve,
          operationId: 'approveApproval',
          confirm: {
            title: 'Approve this request?',
            description: (
              <>
                {approval.requestedBy.name ?? approval.requestedBy.id} asked for
                this
                {approval.amount && approval.asset && (
                  <>
                    , for{' '}
                    <AmountDisplay
                      value={approval.amount}
                      {...amountDisplayOf(approval.asset)}
                    />
                  </>
                )}
                . {approval.effect}
                {approval.warning && (
                  <span className="mt-2 block text-warning-100">
                    {approval.warning}
                  </span>
                )}
                <span className="mt-2 block">
                  It is done as soon as you approve, and the audit log names you
                  both.
                </span>
              </>
            ),
          },
          send: async (body, header) =>
            answerOf(
              (
                await api.POST(`${PATH}/approve`, {
                  params: { path, header },
                  body,
                })
              ).data
            ),
          onDone: afterDecision,
          success: 'Approved, and done.',
        }),
        opsAction({
          id: 'decline',
          label: mine ? 'Withdraw' : 'Decline',
          gate: approval.actions.decline,
          operationId: 'declineApproval',
          variant: 'outline',
          confirm: {
            title: mine ? 'Withdraw this request?' : 'Decline this request?',
            description:
              'The request ends and nothing else changes. The same thing can be asked for again.',
          },
          send: async (body, header) =>
            answerOf(
              (
                await api.POST(`${PATH}/decline`, {
                  params: { path, header },
                  body,
                })
              ).data
            ),
          onDone: afterDecision,
          success: mine
            ? 'Withdrawn. Nothing else has changed.'
            : 'Declined. Nothing else has changed.',
        }),
      ]}
    />
  )
}
