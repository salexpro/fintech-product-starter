'use client'

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import {
  AmountInput,
  Field,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useAnnounce,
} from '@acme/ui'
import { useDemoCaps } from '~components/demo/demo-caps'
import { RoomNote } from '~components/limits/RoomNote'
import { useCanLeave, useMostNow } from '~components/limits/use-room'
import { demoTransferHint } from '~domain/demo/limits'
import { ASSETS } from '~domain/money/assets'
import { describeFundingSource } from '~domain/transfers/funding-sources'
import { limitsHint } from '~domain/transfers/limits'
import type { TransferKind } from '~domain/transfers/transfer'
import { errorMessage } from '~lib/api/errors'

import { pasteRefusedMessage } from './transfer-form'

import { fundingSourcesQueryOptions } from './transfer-queries'

const usd = ASSETS.USD

export interface TransferFieldsProps {
  kind: TransferKind
  amount: string
  onAmountChange: (value: string) => void
  fundingSourceId: string
  onFundingSourceChange: (value: string) => void
  /** Problems by field, from the form's own check or from the server. */
  errors: Readonly<Record<string, string>>
  /** What the customer can spend, for a withdrawal. A decimal string. */
  available?: string
  disabled?: boolean
}

/**
 * The amount and the linked account of a bank transfer. The account is
 * picked from the fixed list the server sends: there is no field to
 * type an account number into.
 */
export function TransferFields({
  kind,
  amount,
  onAmountChange,
  fundingSourceId,
  onFundingSourceChange,
  errors,
  available,
  disabled,
}: TransferFieldsProps) {
  const sources = useQuery(fundingSourcesQueryOptions)
  const demoCaps = useDemoCaps()
  const mostNow = useMostNow(kind, 'USD', available)
  const canLeave = useCanLeave('USD', available)
  const accountError =
    errors.fundingSourceId ??
    (sources.isError
      ? errorMessage(sources.error, 'Your linked accounts did not load.')
      : undefined)

  // A paste the field refused, said under it until the amount changes
  const [pasteNote, setPasteNote] = useState<string | null>(null)
  const announce = useAnnounce()
  const amountError = errors.amount ?? pasteNote

  return (
    <div className="flex flex-col gap-6">
      <Field
        label="Amount"
        hint={
          <>
            {demoCaps ? demoTransferHint(kind, 'USD') : limitsHint(kind, 'USD')}
            {!amountError && (
              <RoomNote
                kind={kind}
                asset="USD"
                amount={amount}
                available={canLeave && available}
              />
            )}
          </>
        }
        error={
          amountError ? <span role="alert">{amountError}</span> : undefined
        }
      >
        <AmountInput
          value={amount}
          onValueChange={(value) => {
            setPasteNote(null)
            onAmountChange(value)
          }}
          onPasteRefused={(reason) => {
            const note = pasteRefusedMessage(reason)
            setPasteNote(note)
            announce(note)
          }}
          currency={usd.code}
          currencySymbol={usd.symbol}
          currencyKind={usd.kind}
          maxDecimals={usd.scale}
          available={canLeave ?? available}
          availableLabel={canLeave === undefined ? undefined : 'Can leave now'}
          maxAmount={mostNow}
          disabled={disabled}
          placeholder="0.00"
        />
      </Field>
      <Field
        label={kind === 'deposit' ? 'From' : 'To'}
        hint={
          kind === 'deposit'
            ? 'The linked bank account the money comes from.'
            : 'The linked bank account the money goes to.'
        }
        error={
          accountError ? <span role="alert">{accountError}</span> : undefined
        }
      >
        <Select
          value={fundingSourceId}
          onValueChange={onFundingSourceChange}
          disabled={disabled || !sources.data}
        >
          <SelectTrigger>
            <SelectValue
              placeholder={
                sources.isPending
                  ? 'Loading your accounts'
                  : 'Choose an account'
              }
            />
          </SelectTrigger>
          <SelectContent>
            {sources.data?.fundingSources.map((source) => (
              <SelectItem key={source.id} value={source.id}>
                {describeFundingSource(source)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </div>
  )
}
