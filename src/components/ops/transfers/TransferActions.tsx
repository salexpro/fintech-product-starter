'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import {
  exitLabelOf,
  exitLineOf,
  PROVIDER_MAY_HAVE_WARNING,
  resolveNotesFor,
  TRANSFER_RESOLVE_NOTE_LABELS,
  type ExitEffect,
} from '~domain/transfers/ops-gate'
import {
  ASK_LINE,
  gateWhileAsked,
  sayingAsked,
  SecondPersonNotice,
} from '~components/ops/approvals/SecondPerson'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { api } from '~lib/api/client'

import {
  transferListsKey,
  transferQueryOptions,
  type OpsTransfer,
} from './transfers-query'
import { Code } from '~components/ops/Code'

const RESOLVE = '/api/ops/v1/transfers/{transferId}/resolve'

const CONFIRM_TITLES: Record<ExitEffect, string> = {
  resume: 'Carry on with this transfer?',
  settle: 'Mark this transfer settled?',
  fail: 'Mark this transfer failed?',
  return: 'Mark this transfer returned?',
}

/** What the page shows of the last parked copy it saw. */
const shownOf = (transfer: OpsTransfer) => ({
  exits: transfer.exits,
  from: transfer.parkedFrom,
  reason: transfer.park?.reason ?? null,
})

/** "Mark failed" as a request: "Ask to mark failed". */
const asking = (words: string) =>
  `Ask to ${words.charAt(0).toLowerCase()}${words.slice(1)}`

/** What the person is told once the server has answered. */
function successOf(transfer: OpsTransfer, effect: ExitEffect): string {
  switch (effect) {
    case 'resume':
      return 'Sent back to carry on. Background work takes it from here.'
    case 'settle':
      return 'Settled. The settlement is posted.'
    case 'fail':
      return transfer.kind === 'withdrawal'
        ? 'Failed. The money is back in the balance of the customer.'
        : 'Failed. What was posted is undone.'
    case 'return':
      return 'Returned. What was posted is undone.'
  }
}

/**
 * The notes a way out offers. Failing a payout the provider may have
 * taken offers only the provider's word that it did not, as the server
 * accepts (resolveNotesFor).
 */
const notesFor = (
  effect: ExitEffect,
  providerMayHave: boolean | null | undefined
) =>
  resolveNotesFor(effect, { providerMayHave: providerMayHave ?? null }).map(
    (value) => ({
      value,
      label: TRANSFER_RESOLVE_NOTE_LABELS[value],
    })
  )

/** One notice above the actions, in the tone of what it warns of. */
function Notice({
  tone,
  children,
}: {
  tone: 'info' | 'warning'
  children: ReactNode
}) {
  return (
    <p
      className={
        tone === 'warning'
          ? 'rounded-control border border-warning-100 bg-warning-10 px-4 py-3 text-body-sm text-warning-100'
          : 'rounded-control border border-border-strong bg-surface-muted px-4 py-3 text-body-sm text-fg'
      }
    >
      {children}
    </p>
  )
}

/**
 * The ways out of `parked` for one transfer, each disabled with the
 * gate's reason when the server would refuse it. Each asks why, from a
 * fixed list, and a fresh authenticator code, before anything is sent.
 * The rest, from the write to what the person is told, is OpsActions.
 *
 * Above the buttons, one plain line per way out says what it does to
 * the transfer and the money. For a payout that can go back to the
 * provider, it also says whether the customer can be paid right now,
 * and whether the provider may have taken it already.
 *
 * Once the transfer leaves `parked`, here or elsewhere, its buttons
 * stay, closed with the gate's reason, as a decided hold's do. The
 * answer is said next to them, and focus moves to the heading of the
 * actions (`headingId`, ActionsSection), so the answer is on screen.
 */
export function TransferActions({
  transfer,
  headingId,
}: {
  transfer: OpsTransfer
  headingId: string
}) {
  const queryClient = useQueryClient()
  const detail = transferQueryOptions(transfer.id)
  const parked = transfer.state === 'parked' && transfer.parkedFrom !== null
  // The ways out of the last parked copy seen, so the buttons outlive
  // the move that closes them
  const [shown, setShown] = useState(() => (parked ? shownOf(transfer) : null))
  if (parked && shown?.exits !== transfer.exits) {
    setShown(shownOf(transfer))
  }
  const exits = shown?.exits ?? []

  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const afterResolve = async (resolved: OpsTransfer) => {
    queryClient.setQueryData(detail.queryKey, resolved)
    await queryClient.invalidateQueries({ queryKey: transferListsKey })
  }
  const staleMessage = () => {
    // Loaded again before this is asked, so this is the fresh copy
    const fresh = queryClient.getQueryData<OpsTransfer>(detail.queryKey)
    return fresh && fresh.state !== 'parked'
      ? 'This transfer was resolved while you were looking at it. The latest version is shown now. There is nothing left to resolve.'
      : undefined
  }
  const lineOf = (to: OpsTransfer['exits'][number]['to']) =>
    shown?.from ? exitLineOf(transfer.kind, shown.from, to, shown.reason) : ''
  const labelOf = (to: OpsTransfer['exits'][number]['to']) =>
    shown?.from ? exitLabelOf(shown.from, to) : ''
  // The bank took it back: keeping it settled is a loss to accept
  const lateReturn = shown?.from === 'settled'
  const goesBackToPayout = transfer.exits.some(
    (exit) => exit.to === 'submitting'
  )
  // The warnings of the page, each for the way out it is about. The
  // confirm repeats the one that applies, so it never says less.
  const notPayable =
    goesBackToPayout && transfer.payout && !transfer.payout.payable
      ? `The customer cannot be paid right now (${transfer.payout.because ?? 'not payable'}). If you carry on, the payout parks again and nothing is sent.`
      : null
  const providerMayHave =
    parked && transfer.park?.providerMayHave ? PROVIDER_MAY_HAVE_WARNING : null
  const warningFor = (to: OpsTransfer['exits'][number]['to']) =>
    to === 'submitting' ? notPayable : to === 'failed' ? providerMayHave : null
  const confirmLine = (to: OpsTransfer['exits'][number]['to']) => {
    const warning = warningFor(to)
    return warning ? (
      <>
        {lineOf(to)}
        <span className="mt-2 block text-warning-100">{warning}</span>
      </>
    ) : (
      lineOf(to)
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {parked ? (
        <dl className="flex flex-col gap-3 text-body-sm">
          {exits.map(({ to }) => (
            <div key={to} className="flex flex-col gap-0.5">
              <dt className="text-label text-fg">{labelOf(to)}</dt>
              <dd className="text-fg-muted">{lineOf(to)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        exits.length === 0 && (
          <p className="text-body-sm text-fg-muted">
            Only a parked transfer is resolved here. Background work moves this
            one, or it has ended.
          </p>
        )
      )}
      {goesBackToPayout && transfer.payout && (
        <Notice tone={transfer.payout.payable ? 'info' : 'warning'}>
          {notPayable ?? 'The customer can be paid right now.'}
        </Notice>
      )}
      {parked && transfer.park?.providerMayHave && (
        <Notice tone="warning">
          The provider may have taken this payout. Ask it for a payout under{' '}
          <Code>{transfer.providerKey}</Code> first. Settle it if there is one.
          Failing a payout the provider took pays the customer twice.
        </Notice>
      )}
      <SecondPersonNotice
        approval={transfer.approval}
        what={
          exits.every((exit) => exit.secondPerson)
            ? 'Resolving this transfer'
            : 'Ending this transfer'
        }
      />
      <OpsActions
        record={transfer}
        refetch={refetch}
        staleMessage={staleMessage}
        focusOnClose={headingId}
        permission="ops:transfers:resolve"
        readOnlyMessage="Your role can look at transfers but cannot resolve them."
        actions={exits.map(({ to, effect, secondPerson: asks }) => {
          const label = labelOf(to)
          const title =
            lateReturn && effect === 'resume'
              ? 'Keep this transfer settled?'
              : CONFIRM_TITLES[effect]
          return opsAction({
            id: to,
            label: asks ? asking(label) : label,
            gate: asks
              ? gateWhileAsked(transfer.actions[to], transfer.approval)
              : transfer.actions[to],
            operationId: 'resolveTransfer',
            variant: effect === 'resume' && !lateReturn ? 'primary' : 'outline',
            confirm: {
              title: asks ? asking(title) : title,
              description: asks ? (
                <>
                  {confirmLine(to)}
                  <span className="mt-2 block">{ASK_LINE}</span>
                </>
              ) : (
                confirmLine(to)
              ),
              tone:
                !asks && (effect === 'fail' || effect === 'return')
                  ? 'danger'
                  : 'default',
              note: {
                label: 'Why',
                placeholder: 'Choose a reason',
                // Only the bank's word fits a deposit the bank took back
                options: notesFor(
                  effect,
                  transfer.park?.providerMayHave
                ).filter(
                  ({ value }) => !lateReturn || value === 'CONFIRMED_WITH_BANK'
                ),
                missing: 'Choose why it is resolved.',
              },
            },
            send: async (body, header) => {
              const { data } = await api.POST(RESOLVE, {
                params: { path: { transferId: transfer.id }, header },
                body: { ...body, to },
              })
              // A failure is thrown by the client, so an answer is here
              if (!data) throw new Error('No answer')
              return data
            },
            onDone: afterResolve,
            success:
              lateReturn && effect === 'resume'
                ? 'Kept settled. The customer keeps the money.'
                : successOf(transfer, effect),
            saying: sayingAsked,
          })
        })}
      />
    </div>
  )
}
