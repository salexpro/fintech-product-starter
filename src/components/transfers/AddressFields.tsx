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
import { describeDestination } from '~domain/transfers/destinations'
import { limitsHint } from '~domain/transfers/limits'
import { errorMessage } from '~lib/api/errors'

import { destinationsQueryOptions } from './transfer-queries'

const acusd = ASSETS.ACUSD

const whenFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

export interface AddressFieldsProps {
  amount: string
  onAmountChange: (value: string) => void
  destinationId: string
  onDestinationChange: (value: string) => void
  errors: Readonly<Record<string, string>>
  /** ACUSD the customer can spend. A decimal string. */
  available?: string
  disabled?: boolean
}

/**
 * The amount of ACUSD and the address it goes to. Only addresses past
 * their cool-off can be picked. One still in it is listed, disabled,
 * with the time it can be used from.
 */
export function AddressFields({
  amount,
  onAmountChange,
  destinationId,
  onDestinationChange,
  errors,
  available,
  disabled,
}: AddressFieldsProps) {
  const destinations = useQuery(destinationsQueryOptions)
  const list = destinations.data?.destinations ?? []
  const none = destinations.isSuccess && list.length === 0
  const addressError =
    errors.destinationId ??
    (destinations.isError
      ? errorMessage(destinations.error, 'Your addresses did not load.')
      : undefined)

  return (
    <div className="flex flex-col gap-5">
      <Field
        label="Amount"
        hint={limitsHint('withdrawal', 'ACUSD')}
        error={
          errors.amount ? <span role="alert">{errors.amount}</span> : undefined
        }
      >
        <AmountInput
          value={amount}
          onValueChange={onAmountChange}
          currency={acusd.code}
          currencyKind={acusd.kind}
          maxDecimals={acusd.scale}
          available={available}
          availableLabel={available === undefined ? undefined : 'Available'}
          disabled={disabled}
          placeholder="0.00"
        />
      </Field>
      <Field
        label="To"
        hint={
          none
            ? 'Add an address below first.'
            : 'An address on your list. A new one can be used once its waiting time is over.'
        }
        error={
          addressError ? <span role="alert">{addressError}</span> : undefined
        }
      >
        <Select
          value={destinationId}
          onValueChange={onDestinationChange}
          disabled={disabled || list.length === 0}
        >
          <SelectTrigger>
            <SelectValue
              placeholder={
                destinations.isPending
                  ? 'Loading your addresses'
                  : 'Choose an address'
              }
            />
          </SelectTrigger>
          <SelectContent>
            {list.map((destination) => (
              <SelectItem
                key={destination.id}
                value={destination.id}
                disabled={!destination.usable}
              >
                {destination.usable
                  ? describeDestination(destination)
                  : `${describeDestination(destination)}, from ${whenFormat.format(new Date(destination.usableAfter))}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </div>
  )
}
