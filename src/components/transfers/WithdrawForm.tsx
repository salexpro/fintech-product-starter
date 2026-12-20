'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Wallet } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useRef, useState, useSyncExternalStore } from 'react'

import {
  finishAmount,
  firstInvalidField,
  RadioCard,
  RadioCardGroup,
  StepUpButton,
  useFocusAfter,
} from '@acme/ui'
import { ActionGate } from '~components/auth/ActionGate'
import { useDemoCaps } from '~components/demo/demo-caps'
import { useMe } from '~components/auth/use-me'
import {
  balancesQueryKey,
  balancesQueryOptions,
} from '~components/balances/balances-query'
import type { TransferRail } from '~domain/transfers/transfer'
import { api } from '~lib/api/client'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { stepUpStore } from '~lib/auth/step-up-store'
import { useStepUpForm } from '~lib/auth/use-step-up-form'
import { stepUpScopeFor } from '~lib/auth/with-step-up'

import { AddressFields } from './AddressFields'
import type { TransferFormProps } from './DepositForm'
import {
  chainWithdrawalSchema,
  insufficientFundsOnAmount,
  isInsufficientFunds,
  transferFormSchema,
  type ChainWithdrawalValues,
  type TransferFormValues,
} from './transfer-form'
import { TransferFields } from './TransferFields'
import {
  bodyOf,
  destinationsQueryOptions,
  transfersQueryKey,
} from './transfer-queries'

const ROUTE = '/api/v1/withdrawals'
// From the generated allowlist: if the route loses its guard, this
// line stops compiling
const scope = stepUpScopeFor(ROUTE, 'post')

/** What the route takes: dollars to an account, or ACUSD to an address. */
type WithdrawRequest = TransferFormValues | ChainWithdrawalValues

/**
 * A withdrawal behind step-up: dollars to a linked bank account, or
 * ACUSD to an address on the customer's list.
 *
 * The form runs in the order that wastes nobody's time: it is checked
 * first, then the person is asked for a code, then the request goes
 * out. Every withdrawal needs a code of its own. The request keeps one
 * idempotency key through the prompt and any resend, so it is the same
 * request to the server however often it has to go.
 *
 * Once the server answers, the amount is locked in the ledger, so the
 * balances are read again. The transfer itself says "Processing" until
 * the money has left.
 */
export function WithdrawForm({ onCreated }: TransferFormProps = {}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const me = useMe()
  const [keys] = useState(() => createIdempotencyKeys<WithdrawRequest>())
  const [rail, setRail] = useState<TransferRail>('bank')
  const [amount, setAmount] = useState('')
  const [fundingSourceId, setFundingSourceId] = useState('')
  const [destinationId, setDestinationId] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  // In the demo the form refuses past the demo's cap, as its hint says
  const demoCaps = useDemoCaps()
  const focusAfter = useFocusAfter()

  // Re-render when this tab learns of a grant, or spends one
  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )

  const balances = useQuery(balancesQueryOptions)
  const availableOf = (code: string) =>
    balances.data?.balances.find((balance) => balance.asset.code === code)
      ?.available

  // The address chosen, while it is still on the list and usable. One
  // removed meanwhile, here or in another tab, is no longer chosen: the
  // field shows it, and the form asks for an address before any code.
  const destinations = useQuery({
    ...destinationsQueryOptions,
    enabled: rail === 'chain',
  })
  const chosenDestination = destinations.data?.destinations.some(
    (destination) => destination.id === destinationId && destination.usable
  )
    ? destinationId
    : ''

  const form = useStepUpForm({
    // Checked against what is available, so a request the server would
    // refuse for lack of money never asks for a code
    schema:
      rail === 'bank'
        ? transferFormSchema('withdrawal', 'USD', availableOf('USD'), demoCaps)
        : chainWithdrawalSchema(availableOf('ACUSD'), demoCaps),
    scope,
    // While the server's kill switch is on it asks for no grant, so
    // the form does not ask for a code either
    enforced: me.data?.stepUpEnforced ?? true,
    submit: (request: WithdrawRequest) =>
      sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.POST(ROUTE, {
          params: { header },
          body: request,
        })
        return bodyOf(data)
      }).catch((error: unknown) => {
        // The balance changed under the page: read it again, so the
        // form shows what is there and checks the next try against it
        if (isInsufficientFunds(error)) {
          void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
        }
        return insufficientFundsOnAmount(error)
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
      ref={formRef}
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        const values =
          rail === 'bank'
            ? { amount: finishAmount(amount), fundingSourceId }
            : { amount: finishAmount(amount), destinationId: chosenDestination }
        void form.submit(values).then((created) => {
          if (created !== undefined) return
          // Stopped: a field to fix, a refusal, or a prompt the person
          // closed. The button that opened the prompt was disabled while
          // it was open and could not take focus back, so focus goes to
          // the first field to fix, or to the button again.
          focusAfter(
            () =>
              firstInvalidField(formRef.current) ??
              formRef.current?.querySelector<HTMLElement>(
                'button[type="submit"]'
              )
          )
        })
      }}
    >
      <ActionGate action="withdraw">
        <div className="flex flex-col gap-6">
          <RadioCardGroup
            value={rail}
            onValueChange={(value) => {
              setRail(value as TransferRail)
              // An amount means another asset on the other side
              setAmount('')
              edit()
            }}
            aria-label="Where the money goes"
            className="grid gap-3 sm:grid-cols-2"
            disabled={busy}
          >
            <RadioCard
              value="bank"
              icon={<Building2 />}
              title="To a bank account"
              description="Dollars to one of your linked accounts."
            />
            <RadioCard
              value="chain"
              icon={<Wallet />}
              title="To an address"
              description="ACUSD to an address on your list."
            />
          </RadioCardGroup>
          {rail === 'bank' ? (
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
              available={availableOf('USD')}
              disabled={busy}
            />
          ) : (
            <AddressFields
              amount={amount}
              onAmountChange={(value) => {
                setAmount(value)
                edit()
              }}
              destinationId={chosenDestination}
              onDestinationChange={(value) => {
                setDestinationId(value)
                edit()
              }}
              errors={form.fieldErrors}
              available={availableOf('ACUSD')}
              disabled={busy}
            />
          )}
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
