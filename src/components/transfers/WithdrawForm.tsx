'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { useState, useSyncExternalStore } from 'react'

import { finishAmount, StepUpButton } from '@acme/ui'
import { ActionGate } from '~components/auth/ActionGate'
import { useMe } from '~components/auth/use-me'
import {
  balancesQueryKey,
  balancesQueryOptions,
} from '~components/balances/balances-query'
import { api } from '~lib/api/client'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { stepUpStore } from '~lib/auth/step-up-store'
import { useStepUpForm } from '~lib/auth/use-step-up-form'
import { stepUpScopeFor } from '~lib/auth/with-step-up'

import type { TransferFormProps } from './DepositForm'
import { transferFormSchema, type TransferFormValues } from './transfer-form'
import { TransferFields } from './TransferFields'
import { bodyOf, transfersQueryKey } from './transfer-queries'

const ROUTE = '/api/v1/withdrawals'
// From the generated allowlist: if the route loses its guard, this
// line stops compiling
const scope = stepUpScopeFor(ROUTE, 'post')
const schema = transferFormSchema('withdrawal')

/**
 * A withdrawal to a linked bank account, behind step-up.
 *
 * The form runs in the order that wastes nobody's time: it is checked
 * first, then the person is asked for a code, then the request goes
 * out. Every withdrawal needs a code of its own. The request keeps one
 * idempotency key through the prompt and any resend, so it is the same
 * request to the server however often it has to go.
 *
 * Once the server answers, the amount is locked in the ledger, so the
 * balances are read again. The transfer itself says "Processing" until
 * the bank has paid it out.
 */
export function WithdrawForm({ onCreated }: TransferFormProps = {}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const me = useMe()
  const [keys] = useState(() => createIdempotencyKeys<TransferFormValues>())
  const [amount, setAmount] = useState('')
  const [fundingSourceId, setFundingSourceId] = useState('')

  // Re-render when this tab learns of a grant, or spends one
  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )

  const balances = useQuery(balancesQueryOptions)
  const available = balances.data?.balances.find(
    (balance) => balance.asset.code === 'USD'
  )?.available

  const form = useStepUpForm({
    schema,
    scope,
    // While the server's kill switch is on it asks for no grant, so
    // the form does not ask for a code either
    enforced: me.data?.stepUpEnforced ?? true,
    submit: (request) =>
      sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.POST(ROUTE, {
          params: { header },
          body: request,
        })
        return bodyOf(data)
      }),
    onSuccess: async ({ transfer }) => {
      // The lock is in the ledger now: what the balances say comes
      // from the server, read again
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: balancesQueryKey }),
        queryClient.invalidateQueries({ queryKey: transfersQueryKey }),
      ])
      if (onCreated) onCreated(transfer.id)
      else router.push(`/app/transfers/${transfer.id}`)
    },
  })

  const busy =
    form.status === 'verifying' ||
    form.status === 'submitting' ||
    form.status === 'success'

  const edit = () => {
    if (form.status === 'idle') form.reset()
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        void form.submit({ amount: finishAmount(amount), fundingSourceId })
      }}
    >
      <ActionGate action="withdraw">
        <div className="flex flex-col gap-6">
          <TransferFields
            kind="withdrawal"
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
            errors={form.fieldErrors}
            available={available}
            disabled={busy}
          />
          {form.formError && (
            <p role="alert" className="text-body-sm text-danger-100">
              {form.formError}
            </p>
          )}
          <StepUpButton
            type="submit"
            className="self-start"
            verified={stepUpStore.has(scope)}
            verifying={form.status === 'verifying'}
            loading={form.status === 'submitting' || form.status === 'success'}
          >
            Withdraw
          </StepUpButton>
        </div>
      </ActionGate>
    </form>
  )
}
