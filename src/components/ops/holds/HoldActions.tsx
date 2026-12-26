'use client'

import { useQueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import {
  HOLD_REJECT_NOTE_LABELS,
  HOLD_REJECT_NOTES,
  HOLD_RELEASE_NOTE_LABELS,
  HOLD_RELEASE_NOTES,
} from '~domain/compliance/holds'
import {
  ASK_LINE,
  gateWhileAsked,
  sayingAsked,
  SecondPersonNotice,
} from '~components/ops/approvals/SecondPerson'
import { opsOverviewQueryOptions } from '~components/ops/home/overview-query'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { api } from '~lib/api/client'
import { approving } from '~lib/auth/with-step-up'

import {
  holdFacts,
  holdMoney,
  releaseApproval,
  releaseEffect,
} from './hold-words'
import { holdListsKey, holdQueryOptions, type Hold } from './holds-query'

const RELEASE = '/api/ops/v1/holds/{holdId}/release'
const REJECT = '/api/ops/v1/holds/{holdId}/reject'

const RELEASE_NOTES = HOLD_RELEASE_NOTES.map((value) => ({
  value,
  label: HOLD_RELEASE_NOTE_LABELS[value],
}))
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
 * What a decision is about, above what it does: whose money and where it
 * goes. The dialog's description is one paragraph, so these are lines in
 * it and not a list of their own.
 */
function Movement({ hold, children }: { hold: Hold; children: ReactNode }) {
  return (
    <>
      <span className="mb-3 flex flex-col gap-1 text-fg">
        {holdFacts(hold).map(({ label, value }) => (
          <span key={label} className="[overflow-wrap:anywhere]">
            {/* The space is for a screen reader, which hears one text */}
            {`${label}: ${value} `}
          </span>
        ))}
      </span>
      {children}
    </>
  )
}

/**
 * Release and Reject for one hold, each disabled with the gate's reason
 * when the server would refuse it. Each says in a dialog how much, whose
 * and where it goes, and asks for a reason from its own fixed list.
 * Release then asks for an authenticator code, which is good for this hold
 * and this reason. From the amount that needs two people on it asks for a
 * second person instead, with the reason, and says so. The rest, from the
 * write to what the person is told, is OpsActions.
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
            confirm: {
              title: `${approval.needed ? 'Ask to release' : 'Release'} ${holdMoney(hold)}?`,
              description: (
                <Movement hold={hold}>
                  {releaseEffect(hold)}
                  {approval.needed && ` ${ASK_LINE}`}
                </Movement>
              ),
              note: {
                label: 'Why it is released',
                placeholder: 'Choose a reason',
                options: RELEASE_NOTES,
                missing: 'Choose why it is released.',
              },
            },
            send: async (body, header) =>
              answerOf(
                (
                  await approving(
                    releaseApproval(hold, body.note),
                    api.POST(RELEASE, {
                      params: { path: { holdId: hold.id }, header },
                      body,
                    })
                  )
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
              title: `Reject ${holdMoney(hold)}?`,
              description: (
                <Movement hold={hold}>
                  The movement is refused and the money goes back to the
                  customer. This cannot be undone.
                </Movement>
              ),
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
