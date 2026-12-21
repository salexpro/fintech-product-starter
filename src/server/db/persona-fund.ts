import 'server-only'

import { PERSONAS, type Persona } from '~domain/demo/personas'
import type { Journal } from '~domain/ledger/journal'
import {
  acusdFor,
  depositInitiated,
  depositSettled,
  mintAccepted,
  mintConfirmed,
  mintLocked,
} from '~domain/ledger/templates'
import { ASSETS, isAssetCode } from '~domain/money/assets'
import { MoneyError, parseDecimal } from '~domain/money/decimal'
import { customerOfUser, type Customer } from '~server/customers/customers'
import { post } from '~server/ledger/post'

import { withTx, type Db } from './client'

/**
 * Gives a demo persona a settled balance, so a flow can be tried by
 * hand on a laptop before there is a way to get money in through the
 * product.
 *
 * It posts real journals through the posting templates, so the ledger
 * stays balanced and `health` stays clean. What it skips is everything
 * around them: there is no transfer row, no screening, no provider and
 * no audit trail of a request. That is why it is a development tool,
 * and runs only where the demo people may be: a database on this
 * machine, or the demo's (src/server/demo/where-people-go.ts).
 */

/** The assets this tool can fund. Shares are left out: see the usage. */
export const FUNDABLE_ASSETS = ['USD', 'ACUSD'] as const
export type FundableAsset = (typeof FUNDABLE_ASSETS)[number]

const customerKeys = PERSONAS.filter((persona) =>
  persona.roles.includes('customer')
).map((persona) => persona.key)
/** The same as a list in words: "jordan, sam and dana". */
const customerNames = `${customerKeys.slice(0, -1).join(', ')} and ${customerKeys.at(-1)}`

export const PERSONA_FUND_USAGE = [
  `Usage: pnpm persona:fund <${customerKeys.join('|')}> <amount> [${FUNDABLE_ASSETS.join('|')}]`,
  '',
  '  pnpm persona:fund jordan 250.00         250 dollars, settled',
  '  pnpm persona:fund jordan 50 ACUSD       50 ACUSD, minted from 50 dollars',
  '',
  'The amount is a plain decimal such as 1250.50. No grouping and no symbol.',
  'USD is the default. An ACUSD amount has at most two decimals, because a',
  'conversion is priced in whole cents.',
  'Shares are not supported: a fill needs a price, which this tool does not',
  'have. Fund dollars and place an order instead.',
  '',
  'It posts ledger entries with no transfer behind them. For local use only.',
].join('\n')

/** The request cannot be carried out. The message says why, for a person. */
export class PersonaFundError extends Error {
  override name = 'PersonaFundError'
}

export interface FundPersonaInput {
  /** The persona's short name, such as `jordan`. */
  key: string
  /** A plain decimal string, such as `250.00`. Never a number. */
  amount: string
  /** USD when left out. */
  asset?: string
}

export interface FundPersonaOptions {
  /**
   * Whether the database may hold the demo people: it is on this
   * machine, or demo mode is on. The tool refuses when it is not.
   */
  allowed: boolean
}

export interface FundPersonaResult {
  persona: Persona
  customer: Customer
  asset: FundableAsset
  /** What was added, in minor units of the asset. */
  amount: bigint
  /** The made-up reference the journals were posted under. New every run. */
  reference: string
  /** The kinds of the journals that were posted, in order. */
  journals: string[]
}

function parseAmount(text: string, asset: FundableAsset): bigint {
  // ACUSD comes from a conversion, which is priced in whole cents, so
  // its amount is read as dollars and cents too
  const { scale } = ASSETS.USD
  let cents: bigint
  try {
    cents = parseDecimal(text, scale)
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error
    throw new PersonaFundError(
      error.code === 'TOO_MANY_DECIMALS'
        ? `"${text}" has more than two decimals. ${
            asset === 'USD'
              ? 'Dollars have two.'
              : 'An ACUSD amount has at most two here, because a conversion is priced in whole cents.'
          }`
        : `"${text}" is not an amount. Use a plain decimal such as 250.00, with no grouping and no symbol.`
    )
  }
  if (cents <= 0n) {
    throw new PersonaFundError('The amount has to be more than zero.')
  }
  return cents
}

function readAsset(text: string | undefined): FundableAsset {
  const code = (text ?? 'USD').toUpperCase()
  if ((FUNDABLE_ASSETS as readonly string[]).includes(code)) {
    return code as FundableAsset
  }
  if (isAssetCode(code)) {
    throw new PersonaFundError(
      `${code} is a share, and shares are not supported: a fill needs a price, which this tool does not have. Fund dollars and place an order instead.`
    )
  }
  throw new PersonaFundError(
    `"${text}" is not an asset this tool can fund. Use ${FUNDABLE_ASSETS.join(' or ')}.`
  )
}

/** What the tool says when it will not run against this database. */
export const PERSONA_FUND_REFUSAL =
  "persona:fund is a development tool. It posts ledger entries with no transfer behind them, and it runs only against a database on this machine (localhost, 127.0.0.1 or ::1), or in demo mode against the demo's own database."

/**
 * Throws the refusal when the database may not hold the demo people.
 * fundPersona calls it first. The script calls it too, before it makes
 * the database handle.
 */
export function refuseElsewhere(options: FundPersonaOptions): void {
  if (!options.allowed) throw new PersonaFundError(PERSONA_FUND_REFUSAL)
}

/**
 * Posts a settled balance for a persona and says what it posted.
 *
 * - Dollars go through the deposit templates: initiated, then settled.
 * - ACUSD is dollars deposited and then converted, through the mint
 *   templates (locked, then mintAccepted, then confirmed), so the
 *   reserve backs every token as it does for a real conversion.
 *
 * Every run uses a new reference, so running it twice adds twice.
 *
 * It throws PersonaFundError, with a message for a person, when the
 * database may not hold the demo people, for a persona that is not known or has no
 * customer record, or for an amount or asset it cannot read.
 */
export async function fundPersona(
  db: Db,
  input: FundPersonaInput,
  options: FundPersonaOptions
): Promise<FundPersonaResult> {
  // First, and before the database is touched
  refuseElsewhere(options)

  const key = input.key.toLowerCase()
  const persona = PERSONAS.find((candidate) => candidate.key === key)
  if (!persona) {
    throw new PersonaFundError(
      `There is no persona called "${input.key}". The customers are ${customerNames}.`
    )
  }
  const asset = readAsset(input.asset)
  const cents = parseAmount(input.amount, asset)

  const customer = await customerOfUser(db, persona.id)
  if (!customer) {
    throw new PersonaFundError(
      persona.roles.includes('customer')
        ? `${persona.name} has no customer record in this database. Run pnpm db:seed first.`
        : `${persona.name} has no customer record: staff hold no balances. The customers are ${customerNames}.`
    )
  }

  const reference = `dev_fund_${crypto.randomUUID()}`
  const deposit = {
    transferId: reference,
    customerId: customer.id,
    amount: cents,
  }
  const journals: Journal[] = [
    depositInitiated(deposit),
    depositSettled(deposit),
  ]
  if (asset === 'ACUSD') {
    const mint = {
      conversionId: reference,
      customerId: customer.id,
      usdAmount: cents,
    }
    journals.push(mintLocked(mint), ...mintAccepted(mint), mintConfirmed(mint))
  }

  // Together or not at all: half a conversion would leave dollars locked
  await withTx(db, async (tx) => {
    for (const journal of journals) await post(tx, journal)
  })

  return {
    persona,
    customer,
    asset,
    amount: asset === 'ACUSD' ? acusdFor(cents) : cents,
    reference,
    journals: journals.map((journal) => journal.kind),
  }
}
