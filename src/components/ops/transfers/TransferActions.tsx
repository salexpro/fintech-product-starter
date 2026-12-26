'use client'

import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { ShortId } from '@acme/ui'
import {
  exitLabelOf,
  exitLineOf,
  PROVIDER_MAY_HAVE_WARNING,
  resolveNotesFor,
  TRANSFER_RESOLVE_NOTE_LABELS,
  type ExitEffect,
  type TransferResolveNote,
} from '~domain/transfers/ops-gate'
import {
  ASK_LINE,
  gateWhileAsked,
  sayingAsked,
  SecondPersonNotice,
} from '~components/ops/approvals/SecondPerson'
import { moneyInWords } from '~components/ops/format'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { customerTitle } from '~components/ops/record/CustomerCard'
import { Notice } from '~components/ops/record/parts'
import { api } from '~lib/api/client'
import type { StepUpApproval } from '~lib/auth/step-up-ui'
import { approving } from '~lib/auth/with-step-up'

import {
  KIND_LABELS,
  transferQueryOptions,
  type OpsTransfer,
} from './transfers-query'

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
  stopped: {
    reason: transfer.park?.reason,
    frozenSince: transfer.payout?.frozenSince,
  },
})

/** "Mark failed" as a request: "Ask to mark failed". */
const asking = (words: string) =>
  `Ask to ${words.charAt(0).toLowerCase()}${words.slice(1)}`

/**
 * What the code for a way out is for, for a person to check above it. It is
 * good for this transfer, this way out and this reason, and nothing else.
 */
function resolveApproval(
  { kind, amount, asset, customer }: OpsTransfer,
  label: string,
  note: TransferResolveNote
): StepUpApproval {
  const money = moneyInWords(amount, asset)
  return {
    title: `${label}: ${KIND_LABELS[kind].toLowerCase()} of ${money}`,
    facts: [
      {
        label: 'Customer',
        value: customerTitle(customer) ?? customer.email ?? 'Unknown',
      },
      { label: 'Why', value: TRANSFER_RESOLVE_NOTE_LABELS[note] },
    ],
  }
}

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

/**
 * The ways out of `parked` for one transfer, each disabled with the
 * gate's reason when the server would refuse it. Each asks why, from a
 * fixed list, and a fresh authenticator code, before anything is sent.
 * The rest, from the write to what the person is told, is OpsActions.
 *
 * Beside each button one plain line says what it does to the transfer
 * and the money. Above them, for a payout that can go back to the
 * provider, stands whether the customer can be paid right now, and
 * whether the provider may have taken it already.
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
  // A freeze changes neither the transfer nor its ways out, only what
  // carrying on comes to
  if (
    parked &&
    (shown?.exits !== transfer.exits ||
      shown.stopped.reason !== transfer.park?.reason ||
      shown.stopped.frozenSince !== transfer.payout?.frozenSince)
  ) {
    setShown(shownOf(transfer))
  }
  const exits = shown?.exits ?? []

  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const afterResolve = (resolved: OpsTransfer) => {
    queryClient.setQueryData(detail.queryKey, resolved)
  }
  const staleMessage = () => {
    // Loaded again before this is asked, so this is the fresh copy
    const fresh = queryClient.getQueryData<OpsTransfer>(detail.queryKey)
    return fresh && fresh.state !== 'parked'
      ? 'This transfer was resolved while you were looking at it. The latest version is shown now. There is nothing left to resolve.'
      : undefined
  }
  const lineOf = (to: OpsTransfer['exits'][number]['to']) =>
    shown?.from ? exitLineOf(transfer.kind, shown.from, to, shown.stopped) : ''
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
      {goesBackToPayout && transfer.payout && (
        <Notice tone={transfer.payout.payable ? 'info' : 'warning'}>
          {notPayable ?? 'The customer can be paid right now.'}
        </Notice>
      )}
      {parked && transfer.park?.providerMayHave && (
        <Notice tone="warning">
          The provider may have taken this payout. Ask it for a payout under{' '}
          <ShortId value={transfer.providerKey} label="key of the payout" />{' '}
          first. Settle it if there is one. Failing a payout the provider took
          pays the customer twice.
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
          const label = asks ? asking(labelOf(to)) : labelOf(to)
          const title =
            lateReturn && effect === 'resume'
              ? 'Keep this transfer settled?'
              : CONFIRM_TITLES[effect]
          return opsAction({
            id: to,
            label,
            description: lineOf(to),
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
              const { data } = await approving(
                resolveApproval(transfer, label, body.note),
                api.POST(RESOLVE, {
                  params: { path: { transferId: transfer.id }, header },
                  // It said so, so it does no more than that
                  body: asks ? { ...body, to, onlyAsk: true } : { ...body, to },
                })
              )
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
