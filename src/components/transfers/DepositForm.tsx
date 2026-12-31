'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'

import {
  Button,
  finishAmount,
  firstInvalidField,
  useFocusAfter,
} from '@acme/ui'
import { ActionGate } from '~components/auth/ActionGate'
import { ErrorWords } from '~components/auth/ErrorWords'
import { useDemoCaps } from '~components/demo/demo-caps'
import { limitsQueryKey } from '~components/limits/limits-query'
import { useRoom } from '~components/limits/use-room'
import { api } from '~lib/api/client'
import { isApiError } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'
import { useSubmitGuard } from '~lib/api/submit-guard'

import {
  actionLabel,
  isAmountRefused,
  issuesOf,
  refusalOnAmount,
  transferFormSchema,
  type TransferFormValues,
} from './transfer-form'
import { TransferFields } from './TransferFields'
import { bodyOf, transfersQueryKey } from './transfer-queries'

const ROUTE = '/api/v1/deposits'

export interface TransferFormProps {
  /**
   * Called with the id of the transfer the server made. By default the
   * person is taken to the transfer's page.
   */
  onCreated?: (transferId: string) => void
}

/**
 * A deposit from a linked bank account.
 *
 * The button names the amount once it is one that can be sent, and can
 * be pressed before that: a press says what is missing, under its field.
 *
 * The form is checked first, with the server's own limits. Then the
 * request goes out under the idempotency key of its content, so a
 * second press after a lost answer is the same request. A second press
 * while it is in flight does nothing, even two in one frame, before
 * the button has rendered as busy (useSubmitGuard). On the server's
 * answer the person is taken to the transfer, which says "Processing"
 * until the bank has said otherwise.
 */
export function DepositForm({ onCreated }: TransferFormProps = {}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const [keys] = useState(() => createIdempotencyKeys<TransferFormValues>())
  const [amount, setAmount] = useState('')
  const [fundingSourceId, setFundingSourceId] = useState('')
  const [checkErrors, setCheckErrors] = useState<Record<string, string>>({})
  const { guard, inFlight } = useSubmitGuard()
  const formRef = useRef<HTMLFormElement>(null)
  // In the demo the form refuses past the demo's cap, as its hint says
  const room = useRoom('deposit', 'USD')
  const schema = transferFormSchema(
    'deposit',
    'USD',
    undefined,
    useDemoCaps(),
    room?.refusalFor
  )
  const focusAfter = useFocusAfter()
  // After a refusal: the first field it marked, or the button, so focus
  // is never left on the page
  const focusOnProblem = () =>
    focusAfter(
      () =>
        firstInvalidField(formRef.current) ??
        formRef.current?.querySelector<HTMLElement>('button[type="submit"]')
    )

  const deposit = useMutation({
    ...writePolicy('createDeposit'),
    mutationFn: (request: TransferFormValues) =>
      sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.POST(ROUTE, {
          params: { header },
          body: request,
        })
        return bodyOf(data)
      }).catch((error: unknown) => {
        // The room changed under the page: read it again
        if (isAmountRefused(error)) {
          void queryClient.invalidateQueries({ queryKey: limitsQueryKey })
        }
        return refusalOnAmount(error)
      }),
    onSuccess: async ({ transfer }) => {
      void queryClient.invalidateQueries({ queryKey: limitsQueryKey })
      await queryClient.invalidateQueries({ queryKey: transfersQueryKey })
      if (onCreated) onCreated(transfer.id)
      else router.push(`/app/transfers/${transfer.id}`)
    },
  })

  const serverErrors = isApiError(deposit.error)
    ? deposit.error.fieldErrors
    : {}
  const errors = { ...serverErrors, ...checkErrors }
  const failure =
    deposit.error &&
    (!isApiError(deposit.error) ||
      Object.keys(deposit.error.fieldErrors).length === 0)
      ? deposit.error
      : null
  const busy = inFlight || deposit.isPending || deposit.isSuccess

  const edit = () => {
    setCheckErrors({})
    if (deposit.isError) deposit.reset()
  }

  return (
    <form
      ref={formRef}
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        const parsed = schema.safeParse({
          amount: finishAmount(amount),
          fundingSourceId,
        })
        if (!parsed.success) {
          setCheckErrors(issuesOf(parsed.error))
          focusOnProblem()
          return
        }
        // The mutation's own state shows a failure under the form
        void guard(() => deposit.mutateAsync(parsed.data)).catch(focusOnProblem)
      }}
    >
      <ActionGate action="deposit" hint="above">
        <div className="flex flex-col gap-6">
          <TransferFields
            kind="deposit"
            amount={amount}
            onAmountChange={(value) => {
              setAmount(value)
              edit()
            }}
            fundingSourceId={fundingSourceId}
            onFundingSourceChange={(value) => {
              setFundingSourceId(value)
              edit()
            }}
            errors={errors}
            disabled={busy}
          />
          {failure && (
            <p role="alert" className="text-body-sm text-danger-100">
              <ErrorWords error={failure} />
            </p>
          )}
          <Button type="submit" size="lg" fullWidth loading={busy}>
            {actionLabel('Deposit', 'USD', amount, schema)}
          </Button>
        </div>
      </ActionGate>
    </form>
  )
}
