'use client'

import { useQueryClient } from '@tanstack/react-query'

import {
  HOLD_REJECT_NOTE_LABELS,
  HOLD_REJECT_NOTES,
} from '~domain/compliance/holds'
import {
  gateWhileAsked,
  sayingAsked,
  SecondPersonNotice,
} from '~components/ops/approvals/SecondPerson'
import { opsOverviewQueryOptions } from '~components/ops/home/overview-query'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { api } from '~lib/api/client'

import { holdListsKey, holdQueryOptions, type Hold } from './holds-query'

const RELEASE = '/api/ops/v1/holds/{holdId}/release'
const REJECT = '/api/ops/v1/holds/{holdId}/reject'

const REJECT_NOTES = HOLD_REJECT_NOTES.map((value) => ({
  value,
  label: HOLD_REJECT_NOTE_LABELS[value],
}))

/**
 * What a person is told when their copy was old and the hold was
 * decided in the meantime. Asking them to decide again would be wrong:
 * a hold is decided once.
 */
function decidedMeanwhileMessage(
  state: Exclude<Hold['state'], 'open'>
): string {
  return `This hold was ${state} while you were looking at it. The latest version is shown now. There is nothing left to decide.`
}

/**
 * Release and Reject for one hold, each disabled with the gate's reason
 * when the server would refuse it. Release asks for an authenticator
 * code first. From the amount that needs two people on it asks for a
 * second person instead, and says so. Reject asks for a reason from the fixed list. The rest,
 * from the write to what the person is told, is OpsActions.
 *
 * On a stale copy the hold is loaded again, and the person is told
 * that someone decided it while they were looking when the fresh copy
 * is decided, or that it changed and to decide again when it is still
 * open. When an answer closes the button that had focus, focus moves to
 * the heading of the decision (`headingId`, ActionsSection), so the
 * answer said next to the buttons is on screen.
 */
export function HoldActions({
  hold,
  headingId,
}: {
  hold: Hold
  headingId: string
}) {
  const queryClient = useQueryClient()
  const detail = holdQueryOptions(hold.id)

  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const afterDecision = async (decided: Hold) => {
    queryClient.setQueryData(detail.queryKey, decided)
    // The lists, and the home that counts what waits
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: holdListsKey }),
      queryClient.invalidateQueries({
        queryKey: opsOverviewQueryOptions().queryKey,
      }),
    ])
  }
  const staleMessage = () => {
    // Loaded again before this is asked, so this is the fresh copy
    const fresh = queryClient.getQueryData<Hold>(detail.queryKey)
    return fresh && fresh.state !== 'open'
      ? decidedMeanwhileMessage(fresh.state)
      : undefined
  }
  const answerOf = (data: Hold | undefined) => {
    // A failure is thrown by the client, so an answer is here
    if (!data) throw new Error('No answer')
    return data
  }

  const { approval } = hold

  return (
    <div className="flex flex-col gap-4">
      <SecondPersonNotice approval={approval} what="Releasing this hold" />
      <OpsActions
        record={hold}
        refetch={refetch}
        staleMessage={staleMessage}
        focusOnClose={headingId}
        permission="ops:holds:decide"
        readOnlyMessage="Your role can look at holds but cannot decide them."
        actions={[
          opsAction({
            id: 'release',
            label: approval.needed ? 'Ask to release' : 'Release',
            gate: gateWhileAsked(hold.actions.release, approval),
            operationId: 'releaseHold',
            send: async (body, header) =>
              answerOf(
                (
                  await api.POST(RELEASE, {
                    params: { path: { holdId: hold.id }, header },
                    body,
                  })
                ).data
              ),
            onDone: afterDecision,
            success: 'Released. The transfer goes on to its next step.',
            saying: sayingAsked,
          }),
          opsAction({
            id: 'reject',
            label: 'Reject',
            gate: hold.actions.reject,
            operationId: 'rejectHold',
            variant: 'outline',
            confirm: {
              title: 'Reject this hold?',
              description:
                'The movement is refused and the money goes back to the customer. This cannot be undone.',
              tone: 'danger',
              note: {
                label: 'Why it is rejected',
                placeholder: 'Choose a reason',
                options: REJECT_NOTES,
                missing: 'Choose why it is rejected.',
              },
            },
            send: async (body, header) =>
              answerOf(
                (
                  await api.POST(REJECT, {
                    params: { path: { holdId: hold.id }, header },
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
