'use client'

import { useQueryClient } from '@tanstack/react-query'

import {
  CONVERSION_POLL_NOTE_LABELS,
  CONVERSION_POLL_NOTES,
} from '~domain/conversions/ops-gate'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { api } from '~lib/api/client'

import {
  CONVERSION_STATE_LABELS,
  opsConversionQueryOptions,
  type OpsConversion,
} from './conversions-query'

const POLL_AGAIN = '/api/ops/v1/conversions/{conversionId}/poll-again'

const NOTES = CONVERSION_POLL_NOTES.map((value) => ({
  value,
  label: CONVERSION_POLL_NOTE_LABELS[value],
}))

/**
 * Ask the issuer again, for one conversion. It is disabled with the gate's
 * reason when the server would refuse it, such as for a conversion the
 * sweeper still asks about, with the time it has left. It asks why,
 * from a fixed list, and no code: it moves no money.
 */
export function ConversionActions({
  conversion,
  headingId,
}: {
  conversion: OpsConversion
  headingId: string
}) {
  const queryClient = useQueryClient()
  const detail = opsConversionQueryOptions(conversion.id)

  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const staleMessage = () => {
    // Loaded again before this is asked, so this is the fresh copy
    const fresh = queryClient.getQueryData<OpsConversion>(detail.queryKey)
    return fresh && fresh.state !== 'submitted'
      ? `This conversion moved on while you were looking at it, and is ${CONVERSION_STATE_LABELS[fresh.state].toLowerCase()} now. The latest version is shown now. There is nothing left to ask.`
      : undefined
  }

  return (
    <OpsActions
      record={conversion}
      refetch={refetch}
      staleMessage={staleMessage}
      focusOnClose={headingId}
      permission="ops:orders:resolve"
      readOnlyMessage="Your role can look at conversions but cannot have the issuer asked again."
      actions={[
        opsAction({
          id: 'pollAgain',
          label: 'Ask the issuer again',
          description:
            'The issuer is asked again on the next run of background work, and then for up to a day. Do this once the cause is fixed.',
          gate: conversion.actions.pollAgain,
          operationId: 'pollConversionAgain',
          confirm: {
            title: 'Ask the issuer about this conversion again?',
            description:
              'It is asked on the next run of background work, and then for up to a day. No money moves by asking.',
            confirmLabel: 'Ask again',
            note: {
              label: 'Why',
              placeholder: 'Choose a reason',
              options: NOTES,
              missing: 'Choose why it is asked again.',
            },
          },
          send: async (body, header) => {
            const { data } = await api.POST(POLL_AGAIN, {
              params: { path: { conversionId: conversion.id }, header },
              body,
            })
            // A failure is thrown by the client, so an answer is here
            if (!data) throw new Error('No answer')
            return data
          },
          onDone: (next) => {
            queryClient.setQueryData(detail.queryKey, next)
          },
          success:
            'The issuer is asked about it again on the next run of background work.',
        }),
      ]}
    />
  )
}
