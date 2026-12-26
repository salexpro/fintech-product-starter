import { z } from 'zod'

import { finishAmount, type PasteRefusal } from '@acme/ui'

import { ASSETS, type AssetCode } from '~domain/money/assets'
import { MoneyError, parseDecimal } from '~domain/money/decimal'
import { formatMoney } from '~domain/money/format'
import { checkAddress, checkLabel } from '~domain/transfers/destinations'
import { checkDemoDeposit, checkDemoWithdrawal } from '~domain/demo/limits'
import { ROOM_ERROR_CODES } from '~domain/limits/room'
import { checkTransferAmount } from '~domain/transfers/limits'
import {
  TRANSFER_ERROR_CODES,
  type TransferAsset,
  type TransferKind,
} from '~domain/transfers/transfer'
import { checkPersonName } from '~domain/travel-rule/names'
import { ApiError, isApiError } from '~lib/api/errors'
import type { components } from '~lib/api/schema.gen'

/** Minor units of a decimal string, or null for one that is not an amount. */
function unitsOf(text: string, scale: number): bigint | null {
  try {
    return parseDecimal(text, scale)
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error
    return null
  }
}

/**
 * What to say of an amount, in minor units, that there is no room for under
 * the limits over time (useRoom). Null for one there is room for.
 */
export type RefusalFor = (units: bigint) => string | null

/**
 * The amount of a transfer, checked with the server's own limits and
 * words, and against what the customer has available and may move now when
 * the form knows it. The server checks again, and its answer wins.
 */
function amountRule(
  kind: TransferKind,
  asset: TransferAsset,
  available?: string,
  demoCaps = false,
  refusalFor?: RefusalFor
) {
  const { scale } = ASSETS[asset]
  return z.string().superRefine((value, context) => {
    if (value.trim() === '') {
      context.addIssue({ code: 'custom', message: 'Enter an amount.' })
      return
    }
    let units: bigint
    try {
      units = parseDecimal(value, scale)
    } catch (error) {
      if (!(error instanceof MoneyError)) throw error
      context.addIssue({
        code: 'custom',
        message: `Enter an amount with at most ${scale} decimals.`,
      })
      return
    }
    // In the demo the hint names the demo's cap, so a refusal names the
    // same one: never the product's larger limit beside it
    if (demoCaps) {
      const capped =
        kind === 'deposit'
          ? checkDemoDeposit(units)
          : checkDemoWithdrawal(asset, units)
      if (!capped.ok) {
        context.addIssue({ code: 'custom', message: capped.message })
        return
      }
    }
    const check = checkTransferAmount(kind, asset, units)
    if (!check.ok) {
      context.addIssue({ code: 'custom', message: check.message })
      return
    }
    const spendable = available === undefined ? null : unitsOf(available, scale)
    if (spendable !== null && units > spendable) {
      context.addIssue({
        code: 'custom',
        message: `You have ${formatMoney(spendable, asset)} available.`,
      })
      return
    }
    const refusal = refusalFor?.(units)
    if (refusal) context.addIssue({ code: 'custom', message: refusal })
  })
}

/**
 * What the deposit and withdraw forms check before anything is sent.
 * The same limits and the same sentences as the server, from the same
 * domain functions, so a person meets a refusal under the field instead
 * of after a round trip. The server checks again on the write.
 */
export function transferFormSchema(
  kind: TransferKind,
  asset: TransferAsset = 'USD',
  /** What the customer can spend, for a withdrawal. A decimal string. */
  available?: string,
  /** Whether the demo's caps apply, as the form's hint says (useDemoCaps). */
  demoCaps = false,
  refusalFor?: RefusalFor
) {
  return z.object({
    amount: amountRule(kind, asset, available, demoCaps, refusalFor),
    fundingSourceId: z.string().min(1, { error: 'Choose an account.' }),
  })
}

/** The form of a withdrawal of ACUSD to an address on the list. */
export function chainWithdrawalSchema(
  /** ACUSD the customer can spend. A decimal string. */
  available?: string,
  /** Whether the demo's caps apply (useDemoCaps). */
  demoCaps = false,
  refusalFor?: RefusalFor
) {
  return z.object({
    amount: amountRule('withdrawal', 'ACUSD', available, demoCaps, refusalFor),
    destinationId: z.string().min(1, { error: 'Choose an address.' }),
  })
}

/**
 * What a transfer does and how much, for its button and for the dialog
 * that asks for its code: "Withdraw $30.00", "Send 5.00 ACUSD". An amount
 * the form would refuse is left out, so it never stands on a button as if
 * it could be sent.
 */
export function actionLabel(
  action: 'Deposit' | 'Withdraw' | 'Send',
  asset: TransferAsset,
  amount: string,
  schema: { shape: { amount: z.ZodType } }
): string {
  const finished = finishAmount(amount)
  return schema.shape.amount.safeParse(finished).success
    ? `${action} ${formatMoney(parseDecimal(finished, ASSETS[asset].scale), asset)}`
    : action
}

/** The choice for a provider that is not on the list. */
export const ANOTHER_PROVIDER = 'another'

/** The answers about an address as its form holds them. Empty until given. */
export interface DetailsFormValues {
  heldBy: string
  providerId: string
  recipient: string
  recipientName: string
}

export const EMPTY_DETAILS: DetailsFormValues = {
  heldBy: '',
  providerId: '',
  recipient: '',
  recipientName: '',
}

type DestinationDetails = components['schemas']['DestinationDetails']

/** Reads the answers into what the route takes, or says what is missing. */
const detailsRule = z
  .object({
    heldBy: z.string(),
    providerId: z.string(),
    recipient: z.string(),
    recipientName: z.string(),
  })
  .transform((values, context): DestinationDetails => {
    const missing = (path: keyof DetailsFormValues, message: string) => {
      context.addIssue({ code: 'custom', path: [path], message })
      return z.NEVER
    }
    const { heldBy, providerId, recipient, recipientName } = values
    if (heldBy !== 'provider' && heldBy !== 'self_hosted') {
      missing('heldBy', 'Choose who holds the wallet.')
    }
    if (heldBy === 'provider' && providerId === '') {
      missing('providerId', 'Choose the provider.')
    }
    if (recipient !== 'self' && recipient !== 'other') {
      return missing('recipient', 'Choose who receives the money.')
    }
    const wallet =
      heldBy === 'provider'
        ? {
            heldBy: 'provider' as const,
            providerId: providerId === ANOTHER_PROVIDER ? null : providerId,
          }
        : { heldBy: 'self_hosted' as const }
    if (recipient === 'self') return { ...wallet, recipient }
    const name = checkPersonName(recipientName)
    return name.ok
      ? { ...wallet, recipient, recipientName: name.name }
      : missing('recipientName', name.message)
  })

/** The form that adds an address, with the server's own checks. */
export const destinationFormSchema = z.object({
  details: detailsRule,
  label: z.string().superRefine((value, context) => {
    const check = checkLabel(value)
    if (!check.ok) context.addIssue({ code: 'custom', message: check.message })
  }),
  address: z.string().superRefine((value, context) => {
    const check = checkAddress(value)
    if (!check.ok) context.addIssue({ code: 'custom', message: check.message })
  }),
})

export type TransferFormValues = z.output<ReturnType<typeof transferFormSchema>>
export type ChainWithdrawalValues = z.output<
  ReturnType<typeof chainWithdrawalSchema>
>

/** How an asset is written in the interface: its symbol and decimals. */
export function displayOfAsset(code: string, scale: number) {
  // The code is written after the number when there is no symbol, so
  // an asset such as ACUSD never shows as a bare number
  if (!(code in ASSETS)) {
    return {
      currency: code,
      symbol: undefined,
      minDecimals: scale,
      maxDecimals: scale,
    }
  }
  const known = ASSETS[code as AssetCode]
  return {
    currency: code,
    symbol: 'symbol' in known ? known.symbol : undefined,
    ...known.display,
  }
}

/** The first message for each field of a failed check, by dotted path. */
export function issuesOf(error: {
  issues: readonly { path: readonly PropertyKey[]; message: string }[]
}): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const issue of error.issues) {
    const path = issue.path.map(String).join('.')
    if (!(path in errors)) errors[path] = issue.message
  }
  return errors
}

/** The refusals that another amount would not get. */
const ABOUT_THE_AMOUNT: readonly string[] = [
  TRANSFER_ERROR_CODES.insufficient_funds,
  ...Object.values(ROOM_ERROR_CODES),
]

/**
 * Whether an error is the server's refusal of the amount: for lack of
 * money, or of room under the limits.
 */
export function isAmountRefused(error: unknown): boolean {
  return isApiError(error) && ABOUT_THE_AMOUNT.includes(error.code)
}

/**
 * Such a refusal is shown under the amount, as the form shows its own
 * check. Any other error goes on as it came.
 */
export function refusalOnAmount(error: unknown): never {
  if (
    isApiError(error) &&
    isAmountRefused(error) &&
    error.problem &&
    Object.keys(error.fieldErrors).length === 0
  ) {
    throw new ApiError(
      error.status,
      {
        ...error.problem,
        errors: [{ path: 'amount', message: error.message }],
      },
      error.requestId
    )
  }
  throw error
}

/**
 * What a person is told when the amount field refuses a paste, so a
 * paste never fails without a word. The field keeps what it had.
 */
export function pasteRefusedMessage(reason: PasteRefusal): string {
  switch (reason) {
    case 'ambiguous':
      return 'That paste could be read as two amounts, so it was not used. Type the amount with a point before the cents, such as 1234.56.'
    case 'partial':
      return 'Only digits can be pasted into part of the amount. Type the amount instead.'
    case 'invalid':
      return 'That paste is not an amount, so it was not used. Type the amount in digits, such as 1234.56.'
  }
}
