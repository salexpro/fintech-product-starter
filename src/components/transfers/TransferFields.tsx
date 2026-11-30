'use client'

import { useQuery } from '@tanstack/react-query'

import {
  AmountInput,
  Field,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@acme/ui'
import { ASSETS } from '~domain/money/assets'
import { describeFundingSource } from '~domain/transfers/funding-sources'
import { limitsHint } from '~domain/transfers/limits'
import type { TransferKind } from '~domain/transfers/transfer'
import { errorMessage } from '~lib/api/errors'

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
  const accountError =
    errors.fundingSourceId ??
    (sources.isError
      ? errorMessage(sources.error, 'Your linked accounts did not load.')
      : undefined)

  return (
    <div className="flex flex-col gap-5">
      <Field
        label="Amount"
        hint={limitsHint(kind, 'USD')}
        error={
          errors.amount ? <span role="alert">{errors.amount}</span> : undefined
        }
      >
        <AmountInput
          value={amount}
          onValueChange={onAmountChange}
          currency={usd.code}
          currencySymbol={usd.symbol}
          currencyKind={usd.kind}
          maxDecimals={usd.scale}
          available={available}
          availableLabel={available === undefined ? undefined : 'Available'}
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
