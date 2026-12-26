'use client'

import { useQueryClient } from '@tanstack/react-query'

import {
  ASK_LINE,
  gateWhileAsked,
  sayingAsked,
  SecondPersonNotice,
} from '~components/ops/approvals/SecondPerson'
import { moneyInWords } from '~components/ops/format'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import {
  TRAVEL_RULE_GATE_MESSAGES,
  TRAVEL_RULE_NOTE_LABELS,
  TRAVEL_RULE_REJECT_NOTES,
  type TravelRuleApproveNote,
} from '~domain/travel-rule/ops-gate'
import { api } from '~lib/api/client'
import type { StepUpApproval } from '~lib/auth/step-up-ui'
import { approving } from '~lib/auth/with-step-up'

import {
  holderWords,
  senderOf,
  travelRuleQueryOptions,
  type TravelRule,
} from './travel-rule-query'

const PATH = '/api/ops/v1/travel-rule/{transferId}'

const optionsOf = <Note extends keyof typeof TRAVEL_RULE_NOTE_LABELS>(
  notes: readonly Note[]
) => notes.map((value) => ({ value, label: TRAVEL_RULE_NOTE_LABELS[value] }))

const answerOf = (data: TravelRule | undefined) => {
  // A failure is thrown by the client, so an answer is here
  if (!data) throw new Error('No answer')
  return data
}

/**
 * What the code for an approval is for, for a person to check above it: how
 * much, whose, where it goes and how the duty was met.
 */
function approveApproval(
  record: TravelRule,
  note: TravelRuleApproveNote
): StepUpApproval {
  const sender = senderOf(record)
  const money = moneyInWords(record.amount, record.asset)
  return {
    title: `${record.approval.needed ? 'Ask to approve' : 'Approve'} the record for ${money}`,
    facts: [
      ...(sender ? [{ label: 'Customer', value: sender }] : []),
      { label: 'To', value: `${holderWords(record)}, ${record.address}` },
      { label: 'How it was met', value: TRAVEL_RULE_NOTE_LABELS[note] },
    ],
  }
}

/**
 * Approve, Reject and Ask again for one record, each disabled with the
 * gate's reason when the server would refuse it. An approval asks how
 * the duty was met and for a fresh code. The rest, from the write to
 * what the person is told, is OpsActions.
 */
export function TravelRuleActions({
  record,
  headingId,
}: {
  record: TravelRule
  headingId: string
}) {
  const queryClient = useQueryClient()
  const detail = travelRuleQueryOptions(record.transferId)
  const path = { transferId: record.transferId }

  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const afterDecision = async (decided: TravelRule) => {
    // The answer to a write leaves the names out. The ones on screen
    // stay, and the record is read again
    const before = queryClient.getQueryData<TravelRule>(detail.queryKey)
    queryClient.setQueryData(detail.queryKey, {
      ...decided,
      names: before?.names ?? decided.names,
    })
    await refetch()
  }
  const staleMessage = () => {
    const fresh = queryClient.getQueryData<TravelRule>(detail.queryKey)
    return fresh && fresh.state !== 'in_review'
      ? 'This record moved on while you were looking at it. The latest version is shown now. There is nothing left to decide.'
      : undefined
  }

  const { approval } = record

  return (
    <div className="flex flex-col gap-4">
      <SecondPersonNotice approval={approval} what="Approving this record" />
      <OpsActions
        record={{ id: record.transferId, version: record.version }}
        refetch={refetch}
        staleMessage={staleMessage}
        focusOnClose={headingId}
        permission="ops:travel-rule:decide"
        readOnlyMessage={
          TRAVEL_RULE_GATE_MESSAGES.TRAVEL_RULE_DECIDE_NOT_PERMITTED
        }
        actions={[
          opsAction({
            id: 'approve',
            label: approval.needed ? 'Ask to approve' : 'Approve',
            gate: gateWhileAsked(record.actions.approve, approval),
            operationId: 'approveTravelRule',
            confirm: {
              title: approval.needed
                ? 'Ask to approve this record?'
                : 'Approve this record?',
              description: approval.needed
                ? `Once approved, the send goes on to the custodian. Ask only once what the rule asks for was done, and say how. ${ASK_LINE}`
                : 'The send goes on to the custodian. Approve only once what the rule asks for was done, and say how.',
              note: {
                label: 'How it was met',
                placeholder: 'Choose how',
                options: optionsOf(record.approveNotes),
                missing: 'Choose how it was met.',
              },
            },
            send: async (body, header) =>
              answerOf(
                (
                  await approving(
                    approveApproval(record, body.note),
                    api.POST(`${PATH}/approve`, {
                      params: { path, header },
                      // It said so, so it does no more than that
                      body: approval.needed ? { ...body, onlyAsk: true } : body,
                    })
                  )
                ).data
              ),
            onDone: afterDecision,
            success: 'Approved. The send goes on to its next step.',
            saying: sayingAsked,
          }),
          opsAction({
            id: 'ask_again',
            label: 'Ask again',
            gate: record.actions.ask_again,
            operationId: 'askTravelRuleAgain',
            variant: 'outline',
            send: async (body, header) =>
              answerOf(
                (
                  await api.POST(`${PATH}/ask-again`, {
                    params: { path, header },
                    body,
                  })
                ).data
              ),
            onDone: afterDecision,
            success: 'Under way again. The page shows what comes back.',
          }),
          opsAction({
            id: 'reject',
            label: 'Reject',
            gate: record.actions.reject,
            operationId: 'rejectTravelRule',
            variant: 'outline',
            confirm: {
              title: 'Reject this send?',
              description:
                'The send ends and the money goes back to the customer, who is told only that it could not be completed. This cannot be undone.',
              tone: 'danger',
              note: {
                label: 'Why it is rejected',
                placeholder: 'Choose a reason',
                options: optionsOf(TRAVEL_RULE_REJECT_NOTES),
                missing: 'Choose why it is rejected.',
              },
            },
            send: async (body, header) =>
              answerOf(
                (
                  await api.POST(`${PATH}/reject`, {
                    params: { path, header },
                    body,
                  })
                ).data
              ),
            onDone: afterDecision,
            success: 'Rejected. The money goes back to the customer.',
          }),
        ]}
      />
    </div>
  )
}
