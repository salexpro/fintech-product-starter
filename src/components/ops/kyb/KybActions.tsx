'use client'

import { useQueryClient } from '@tanstack/react-query'

import { opsOverviewQueryOptions } from '~components/ops/home/overview-query'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import {
  KYB_APPROVE_REASON_CODES,
  KYB_APPROVE_REASONS,
  KYB_CHANGE_REQUEST_CODES,
  KYB_CHANGE_REQUESTS,
  KYB_REJECT_REASON_CODES,
  KYB_REJECT_REASONS,
  type KybApproveReason,
} from '~domain/business/application'
import { api } from '~lib/api/client'
import type { IdempotencyHeaders } from '~lib/api/idempotency'
import type { paths } from '~lib/api/schema.gen'

import {
  KYB_STATE_PILLS,
  kybApplicationQueryOptions,
  kybListsKey,
  type KybApplicationDetail,
} from './kyb-query'

const DECIDE = '/api/ops/v1/kyb/applications/{applicationId}/decision'
type Decision =
  paths[typeof DECIDE]['post']['requestBody']['content']['application/json']

const APPROVE_OPTIONS = KYB_APPROVE_REASON_CODES.map((value) => ({
  value,
  label: KYB_APPROVE_REASONS[value],
}))
const CHANGE_OPTIONS = KYB_CHANGE_REQUEST_CODES.map((value) => ({
  value,
  label: KYB_CHANGE_REQUESTS[value].label,
}))
const REJECT_OPTIONS = KYB_REJECT_REASON_CODES.map((value) => ({
  value,
  label: `${KYB_REJECT_REASONS[value].label} (${
    KYB_REJECT_REASONS[value].retryAllowed ? 'can apply again' : 'final'
  })`,
}))

/** The demo has no way back to a customer a visitor started. */
const DEMO_DEAD_END =
  'In the demo it ends there: nobody can go back to the applicant and make the change. Approve or reject to see a decision.'

/**
 * Approve, ask for a change and reject, each closed with the gate's
 * reason when the server would refuse it. An approval asks why when
 * anything was referred or flagged. A decision answers with little, so
 * the application is loaded again before its answer is shown.
 */
export function KybActions({
  detail,
  headingId,
  demo,
}: {
  detail: KybApplicationDetail
  /** Takes focus when an answer closes the button that had it. */
  headingId: string
  demo: boolean
}) {
  const queryClient = useQueryClient()
  const { application, actions, approvalNeedsReason } = detail
  const query = kybApplicationQueryOptions(application.id)

  const refetch = () => queryClient.refetchQueries({ queryKey: query.queryKey })
  const onDone = async () => {
    await refetch()
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: kybListsKey }),
      queryClient.invalidateQueries({
        queryKey: opsOverviewQueryOptions().queryKey,
      }),
    ])
  }
  const decide = (body: Decision, header: IdempotencyHeaders) =>
    api.POST(DECIDE, {
      params: { path: { applicationId: application.id }, header },
      body,
    })
  const staleMessage = () => {
    // Loaded again before this is asked, so this is the fresh copy
    const state = queryClient.getQueryData<KybApplicationDetail>(query.queryKey)
      ?.application.state
    return state && state !== 'in_review'
      ? `This application is ${KYB_STATE_PILLS[state].label.toLowerCase()} now and no longer waits for a reviewer. The latest version is shown.`
      : undefined
  }
  const approve = {
    id: 'approve',
    label: 'Approve',
    gate: actions.approve,
    operationId: 'decideKybApplication',
    onDone,
    success: 'Approved. The business is verified and can move money.',
  } as const
  const approveDialog = {
    title: 'Approve this business?',
    description:
      'The business is verified at once and can move money. This cannot be undone.',
  }

  return (
    <OpsActions
      record={application}
      refetch={refetch}
      staleMessage={staleMessage}
      focusOnClose={headingId}
      permission="ops:kyb:decide"
      readOnlyMessage="Your role can look at business reviews but cannot decide them."
      actions={[
        approvalNeedsReason
          ? opsAction({
              ...approve,
              confirm: {
                ...approveDialog,
                note: {
                  label: 'Why it is approved all the same',
                  placeholder: 'Choose a reason',
                  options: APPROVE_OPTIONS,
                  missing: 'Choose why it is approved.',
                },
              },
              send: ({ expectedVersion, note }, header) =>
                decide(
                  {
                    decision: 'approve',
                    reason: note as KybApproveReason,
                    expectedVersion,
                  },
                  header
                ),
            })
          : opsAction({
              ...approve,
              confirm: approveDialog,
              send: ({ expectedVersion }, header) =>
                decide({ decision: 'approve', expectedVersion }, header),
            }),
        opsAction({
          id: 'request_changes',
          label: 'Ask for a change',
          gate: actions.request_changes,
          operationId: 'decideKybApplication',
          variant: 'outline',
          confirm: {
            title: 'Ask the applicant for a change?',
            description: `They are told which part to look at, and not who was flagged or why. They have thirty days to send it again.${
              demo ? ` ${DEMO_DEAD_END}` : ''
            }`,
            confirmLabel: 'Ask for it',
            note: {
              label: 'What to look at again',
              placeholder: 'Choose a part',
              options: CHANGE_OPTIONS,
              missing: 'Choose what to look at again.',
            },
          },
          send: ({ expectedVersion, note }, header) =>
            decide(
              { decision: 'request_changes', reason: note, expectedVersion },
              header
            ),
          onDone,
          success: 'Asked. The application comes back once it is sent again.',
        }),
        opsAction({
          id: 'reject',
          label: 'Reject',
          gate: actions.reject,
          operationId: 'decideKybApplication',
          variant: 'outline',
          confirm: {
            title: 'Reject this application?',
            description:
              'The reason decides whether the business may apply again. A final reason is never told to them. This cannot be undone.',
            tone: 'danger',
            note: {
              label: 'Why it is rejected',
              placeholder: 'Choose a reason',
              options: REJECT_OPTIONS,
              missing: 'Choose why it is rejected.',
            },
          },
          send: ({ expectedVersion, note }, header) =>
            decide(
              { decision: 'reject', reason: note, expectedVersion },
              header
            ),
          onDone,
          success:
            'Rejected. The applicant sees that the application was declined.',
        }),
      ]}
    />
  )
}
