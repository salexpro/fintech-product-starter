'use client'

import { useQueryClient } from '@tanstack/react-query'

import {
  RESOLVE_REASON_LABELS,
  RESOLVE_REASON_LINES,
  type ResolveReason,
} from '~domain/reconciliation/break'
import { formatAmount } from '@acme/ui'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { api } from '~lib/api/client'

import {
  breakQueryOptions,
  formatDay,
  LINE_KIND_LABELS,
  reconListKeys,
  type BankLine,
  type ReconBreak,
} from './recon-query'

const RESOLVE = '/api/ops/v1/reconciliation/breaks/{breakId}/resolve'

const CONFIRM_TITLES: Record<ResolveReason, string> = {
  OFFSET_AT_BANK: 'Pair the two lines?',
  BANK_FEE_ACCEPTED: 'Accept it as a bank fee?',
  EXPLAINED_OUTSIDE: 'Accept it as explained?',
}

const SUCCESS: Record<ResolveReason, string> = {
  OFFSET_AT_BANK: 'Paired. The two lines cancel out.',
  BANK_FEE_ACCEPTED: 'Accepted as a bank fee. Nothing was booked.',
  EXPLAINED_OUTSIDE: 'Accepted as explained. Nothing was booked.',
}

/** A line of the bank in a few words, for the list to choose from. */
const lineLabel = (line: BankLine) => {
  const digits =
    formatAmount(line.amount, { minDecimals: 2 })?.digits ?? line.amount
  const way = line.amount.startsWith('-') ? 'out' : 'in'
  const reference = line.providerReference
    ? `, reference ${line.providerReference}`
    : ''
  return `$${digits} ${way}, ${LINE_KIND_LABELS[line.kind].toLowerCase()}, ${formatDay(line.bookedAt)}${reference}`
}

/**
 * The ways a person can end a break, each with a line that says when to
 * use it, closed with the gate's reason when the server would refuse.
 */
export function BreakActions({
  record,
  headingId,
}: {
  record: ReconBreak
  headingId: string
}) {
  const queryClient = useQueryClient()
  const { queryKey } = breakQueryOptions(record.id)
  const afterResolve = async (ended: ReconBreak) => {
    queryClient.setQueryData(queryKey, ended)
    await Promise.all(
      reconListKeys.map((key) =>
        queryClient.invalidateQueries({ queryKey: key })
      )
    )
  }

  const send = async (
    body: { reason: ResolveReason; offsetLineId?: string },
    expectedVersion: number,
    header: Parameters<
      Parameters<typeof opsAction<never, ReconBreak>>[0]['send']
    >[1]
  ) => {
    const { data } = await api.POST(RESOLVE, {
      params: { path: { breakId: record.id }, header },
      body: { ...body, expectedVersion },
    })
    // A failure is thrown by the client, so an answer is here
    if (!data) throw new Error('No answer')
    return data
  }

  const common = (reason: ResolveReason) => ({
    id: reason,
    label: RESOLVE_REASON_LABELS[reason],
    gate: record.actions[reason],
    operationId: 'resolveReconBreak' as const,
    variant: 'outline' as const,
    onDone: afterResolve,
    success: SUCCESS[reason],
  })
  const confirm = (reason: ResolveReason) => ({
    title: CONFIRM_TITLES[reason],
    description: RESOLVE_REASON_LINES[reason],
  })

  return (
    <div className="flex flex-col gap-4">
      {record.state === 'open' && (
        <dl className="flex flex-col gap-3 text-body-sm">
          {record.reasons.map((reason) => (
            <div key={reason} className="flex flex-col gap-0.5">
              <dt className="text-label text-fg">
                {RESOLVE_REASON_LABELS[reason]}
              </dt>
              <dd className="text-fg-muted">{RESOLVE_REASON_LINES[reason]}</dd>
            </div>
          ))}
        </dl>
      )}
      <OpsActions
        record={record}
        refetch={() => queryClient.refetchQueries({ queryKey })}
        focusOnClose={headingId}
        permission="ops:recon:resolve"
        readOnlyMessage="Your role can look at breaks but cannot end them."
        actions={record.reasons.map((reason) =>
          reason === 'OFFSET_AT_BANK'
            ? opsAction<string, ReconBreak>({
                ...common(reason),
                confirm: {
                  ...confirm(reason),
                  note: {
                    label: 'The line that cancels it',
                    placeholder: 'Choose a line',
                    options: record.offsets.map((line) => ({
                      value: line.id,
                      label: lineLabel(line),
                    })),
                    missing: 'Choose the line to pair with.',
                  },
                },
                send: ({ expectedVersion, note }, header) =>
                  send({ reason, offsetLineId: note }, expectedVersion, header),
              })
            : opsAction<never, ReconBreak>({
                ...common(reason),
                confirm: confirm(reason),
                send: ({ expectedVersion }, header) =>
                  send({ reason }, expectedVersion, header),
              })
        )}
      />
    </div>
  )
}
