'use client'

import { useQueryClient } from '@tanstack/react-query'

import {
  DECLINE_REASON_CODES,
  DECLINE_REASONS,
} from '~domain/onboarding/application'
import { opsOverviewQueryOptions } from '~components/ops/home/overview-query'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { api } from '~lib/api/client'

import {
  KYC_STATE_PILLS,
  kycApplicationQueryOptions,
  kycListsKey,
  type KycApplicationDetail,
} from './kyc-query'

const DECIDE = '/api/ops/v1/kyc/applications/{applicationId}/decision'

/**
 * The reasons a reviewer can reject for, from the fixed list. Each says
 * whether the person may apply again, which the reason decides.
 */
export const REJECT_REASONS = DECLINE_REASON_CODES.map((value) => ({
  value,
  label: `${DECLINE_REASONS[value].label} (${
    DECLINE_REASONS[value].retryAllowed ? 'can apply again' : 'final'
  })`,
}))

/**
 * What a person is told when their copy was old and the application
 * no longer waits for a reviewer. Asking them to decide again would be
 * wrong.
 */
function movedOnMessage(state: KycApplicationDetail['application']['state']) {
  if (state === 'approved' || state === 'rejected') {
    return `This application was ${state} while you were looking at it. The latest version is shown now. There is nothing left to decide.`
  }
  return `This application is ${KYC_STATE_PILLS[state].label.toLowerCase()} now and no longer waits for a reviewer. The latest version is shown.`
}

/**
 * Approve and Reject for one identity application, each disabled with
 * the gate's reason when the server would refuse it. Approve asks to
 * confirm, since it verifies the customer at once. Reject asks for a
 * reason from the fixed list. The rest, from the write to what the
 * person is told, is OpsActions.
 *
 * Deciding moves no money, so neither asks for a fresh code. When an
 * answer closes the button that had focus, focus moves to the heading
 * of the decision (`headingId`, ActionsSection), so the answer said
 * next to the buttons is on screen.
 */
export function KycActions({
  detail,
  headingId,
}: {
  detail: KycApplicationDetail
  headingId: string
}) {
  const queryClient = useQueryClient()
  const query = kycApplicationQueryOptions(detail.application.id)
  const path = { applicationId: detail.application.id }

  const refetch = () => queryClient.refetchQueries({ queryKey: query.queryKey })
  const afterDecision = async (decided: KycApplicationDetail) => {
    queryClient.setQueryData(query.queryKey, decided)
    // The lists, and the home that counts what waits
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: kycListsKey }),
      queryClient.invalidateQueries({
        queryKey: opsOverviewQueryOptions().queryKey,
      }),
    ])
  }
  const staleMessage = () => {
    // Loaded again before this is asked, so this is the fresh copy
    const fresh = queryClient.getQueryData<KycApplicationDetail>(query.queryKey)
    return fresh && fresh.application.state !== 'in_review'
      ? movedOnMessage(fresh.application.state)
      : undefined
  }
  const answerOf = (data: KycApplicationDetail | undefined) => {
    // A failure is thrown by the client, so an answer is here
    if (!data) throw new Error('No answer')
    return data
  }

  return (
    <OpsActions
      record={detail.application}
      refetch={refetch}
      staleMessage={staleMessage}
      focusOnClose={headingId}
      permission="ops:kyc:decide"
      readOnlyMessage="Your role can look at identity reviews but cannot decide them."
      actions={[
        opsAction({
          id: 'approve',
          label: 'Approve',
          gate: detail.actions.approve,
          operationId: 'decideKycApplication',
          confirm: {
            title: 'Approve this application?',
            description:
              'The customer is verified at once and can move money. This cannot be undone.',
          },
          send: async ({ expectedVersion }, header) =>
            answerOf(
              (
                await api.POST(DECIDE, {
                  params: { path, header },
                  body: { decision: 'approve', expectedVersion },
                })
              ).data
            ),
          onDone: afterDecision,
          success: 'Approved. The customer is verified and can move money.',
        }),
        opsAction({
          id: 'reject',
          label: 'Reject',
          gate: detail.actions.reject,
          operationId: 'decideKycApplication',
          variant: 'outline',
          confirm: {
            title: 'Reject this application?',
            description:
              'The reason decides whether the person may apply again. Some reasons are never told to them. This cannot be undone.',
            tone: 'danger',
            note: {
              label: 'Why it is rejected',
              placeholder: 'Choose a reason',
              options: REJECT_REASONS,
              missing: 'Choose why it is rejected.',
            },
          },
          send: async ({ expectedVersion, note }, header) =>
            answerOf(
              (
                await api.POST(DECIDE, {
                  params: { path, header },
                  body: { decision: 'reject', reason: note, expectedVersion },
                })
              ).data
            ),
          onDone: afterDecision,
          success:
            'Rejected. The customer sees that the application was declined.',
        }),
      ]}
    />
  )
}
