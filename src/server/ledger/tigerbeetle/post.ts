import 'server-only'

import { inArray } from 'drizzle-orm'
import type { Account, ErrorCodes, Transfer } from 'tigerbeetle-node'
import {
  CreateAccountStatus,
  CreateTransferStatus,
  TransferFlags,
} from 'tigerbeetle-node/dist/bindings.js'

import { balanceDelta } from '~domain/ledger/accounts'
import { ASSET_LEDGERS, journalCode } from '~domain/ledger/codes'
import type { Entry, Journal } from '~domain/ledger/journal'
import { pairsOf, type PairSide } from '~domain/ledger/pairs'
import type { AssetCode } from '~domain/money/assets'
import type { Tx } from '~server/db/client'
import { ledgerJournals } from '~server/db/schema'

import type { LedgerAccount } from '../accounts'
import { tigerBeetleNamespace } from '../choice'
import {
  InsufficientFundsError,
  JournalConflictError,
  LedgerAheadError,
  PostTooLargeError,
} from '../errors'
import type { LedgerPort, PostResult } from '../port'
import {
  accountsOf,
  insertEntries,
  insertJournal,
  rebuilt,
  type Line,
} from '../register'
import { tigerBeetle } from './client'
import { accountIdOf, namespaceTag, transferIdOf, uuidToInt } from './ids'
import { accountRecord, balanceIn, findAll } from './records'

/**
 * Posting to TigerBeetle, which has the last word on whether a journal
 * happened. Postgres keeps the register of them, in the caller's
 * transaction. The order is always the same:
 *
 *   1. read what TigerBeetle holds under the references of the call
 *   2. write the register
 *   3. send what is new as one chain, which lands whole or not at all
 *
 * and then the caller commits. A run that is lost in between is asked for
 * again. Its ids are worked out from the journals, so it finds what it left
 * and moves nothing twice.
 *
 * The register comes right before the chain. A run whose transaction has
 * ended, because its process stood still, fails there and sends nothing.
 */

/**
 * Tries for one journal. Each refusal for lack of funds spends one, and
 * the next post walks past the spent ones, a request for each.
 */
const MAX_ATTEMPTS = 100

const { created, id_already_failed, linked_event_failed } = CreateTransferStatus
const { exceeds_credits, exceeds_debits } = CreateTransferStatus

/** A journal of the call, as TigerBeetle is to hold it. */
interface Plan {
  journal: Journal
  /** Names the journal among those TigerBeetle holds. */
  key: string
  lines: { entry: Entry; account: LedgerAccount; record: Account }[]
  /** Its legs. The ids and flags depend on the try and on the chain. */
  legs: Transfer[]
  idOf: (leg: number) => bigint
  attempt: number
}

const keyOf = (reference: bigint, code: number) => `${reference}|${code}`

async function plansFor(tx: Tx, journals: readonly Journal[]): Promise<Plan[]> {
  const namespace = await tigerBeetleNamespace(tx)
  const accounts = await accountsOf(
    tx,
    journals.flatMap(({ entries }) => entries)
  )
  const accountId = (asset: AssetCode, { account, bucket }: PairSide) =>
    accountIdOf(namespace, { id: accounts.get(account)!.id, asset, bucket })

  return journals.map((journal) => {
    const reference = uuidToInt(journal.reference)
    const code = journalCode(journal.kind)
    const plan: Plan = {
      journal,
      key: keyOf(reference, code),
      lines: journal.entries.map((entry) => {
        const account = accounts.get(entry.account)!
        const { asset, bucket } = entry
        const record = accountRecord(namespace, account, asset, bucket)
        return { entry, account, record }
      }),
      legs: pairsOf(journal).map(({ asset, amount, debit, credit }) => ({
        id: 0n,
        debit_account_id: accountId(asset, debit),
        credit_account_id: accountId(asset, credit),
        amount,
        pending_id: 0n,
        user_data_128: reference,
        user_data_64: namespaceTag(namespace),
        user_data_32: 0,
        timeout: 0,
        ledger: ASSET_LEDGERS[asset],
        code,
        flags: TransferFlags.none,
        timestamp: 0n,
      })),
      idOf: (leg) => transferIdOf(namespace, journal, leg, plan.attempt),
      attempt: 0,
    }
    return plan
  })
}

/** What TigerBeetle holds under the references of these journals, by key. */
async function heldFor(plans: readonly Plan[]) {
  // Each reference once, with the namespace: another database on the cluster
  // can have the same one
  const references = new Map(
    plans.map(({ legs: [leg] }) => [leg.user_data_128, leg.user_data_64])
  )
  const found = await Promise.all(
    [...references].map(([reference, tag]) =>
      findAll(tigerBeetle.queryTransfers, {
        user_data_128: reference,
        user_data_64: tag,
      })
    )
  )
  return Map.groupBy(found.flat(), (leg) => keyOf(leg.user_data_128, leg.code))
}
type Held = Awaited<ReturnType<typeof heldFor>>

/**
 * Whether TigerBeetle holds a journal, leg by leg. The `linked` flag of a
 * leg says where in a chain it was sent, so it is left out.
 */
function isHeld({ journal, key, legs }: Plan, held: Held): boolean {
  const there = held.get(key)
  if (!there) return false
  const same =
    there.length === legs.length &&
    legs.every(
      (leg, index) =>
        leg.debit_account_id === there[index].debit_account_id &&
        leg.credit_account_id === there[index].credit_account_id &&
        leg.amount === there[index].amount
    )
  if (same) return true
  throw new JournalConflictError(
    'DIFFERENT_ENTRIES',
    `TigerBeetle holds a ${journal.kind} journal for ${journal.reference} with other entries`
  )
}

/**
 * The journals TigerBeetle does not hold. It throws when TigerBeetle holds
 * one under the same reference that neither the register nor this call
 * knows: somebody decided something else, and that has to be settled first.
 */
async function notHeld(tx: Tx, plans: readonly Plan[]): Promise<Plan[]> {
  const held = await heldFor(plans)
  const known = new Set(plans.map(({ key }) => key))
  if ([...held.keys()].some((key) => !known.has(key))) {
    const registered = await tx
      .select({
        kind: ledgerJournals.kind,
        reference: ledgerJournals.reference,
      })
      .from(ledgerJournals)
      .where(
        inArray(
          ledgerJournals.reference,
          plans.map(({ journal }) => journal.reference)
        )
      )
    for (const { kind, reference } of registered) {
      known.add(keyOf(uuidToInt(reference), journalCode(kind)))
    }
    for (const [key, [leg]] of held) {
      if (known.has(key)) continue
      throw new LedgerAheadError(
        plans.find(({ legs }) => legs[0].user_data_128 === leg.user_data_128)!
          .journal.reference
      )
    }
  }
  return plans.filter((plan) => !isHeld(plan, held))
}

/** Writes the journals that are not in the register yet, with their entries. */
async function register(tx: Tx, plans: readonly Plan[]) {
  const results: PostResult[] = []
  const added: Plan[] = []
  const lines: Line[] = []
  for (const plan of plans) {
    const result = await insertJournal(tx, plan.journal)
    results.push(result)
    if (result.replayed) continue
    added.push(plan)
    for (const { entry, account } of plan.lines) {
      lines.push({ journalId: result.journal.id, entry, account })
    }
  }
  await insertEntries(tx, lines)
  return { results, added }
}

/** Passes on what TigerBeetle answers, with a name for "too much at once". */
async function inOneRequest<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer
  } catch (error) {
    const tooMuch = 'ERR_TOO_MUCH_DATA' satisfies ErrorCodes
    if (error instanceof Error && 'code' in error && error.code === tooMuch) {
      throw new PostTooLargeError({ cause: error })
    }
    throw error
  }
}

/** TigerBeetle refuses a transfer to an account that is not there. */
async function openAccounts(plans: readonly Plan[]) {
  if (plans.length === 0) return
  const records = new Map(
    plans.flatMap(({ lines }) => lines.map(({ record }) => [record.id, record]))
  )
  const answers = await inOneRequest(
    tigerBeetle.createAccounts([...records.values()])
  )
  for (const { status } of answers) {
    if (
      status !== CreateAccountStatus.created &&
      status !== CreateAccountStatus.exists
    ) {
      throw new Error(
        `TigerBeetle refused an account: ${CreateAccountStatus[status]}`
      )
    }
  }
}

/**
 * What was missing, in the words of the entry. The balance is read once
 * the refusal is in, so under load it can be that of a moment later.
 */
async function shortOf(
  chain: readonly Plan[],
  plan: Plan,
  refused: bigint
): Promise<InsufficientFundsError> {
  const lineOf = ({ lines }: Plan) =>
    lines.find(({ record }) => record.id === refused)
  const { entry, account } = lineOf(plan)!
  const [record] = await tigerBeetle.lookupAccounts([refused])
  // What the journals before it would have left
  const balance = chain.slice(0, chain.indexOf(plan)).reduce(
    (sum, before) => {
      const line = lineOf(before)
      return line ? sum + balanceDelta(line.entry, account.normalSide) : sum
    },
    balanceIn(record, account)
  )
  return new InsufficientFundsError(
    account.code,
    entry.asset,
    entry.bucket,
    balance,
    entry.amount
  )
}

/**
 * Sends the journals as one chain, until TigerBeetle has all of them or
 * says why not. Every answer but `created` for the whole chain means that
 * none of it was written now.
 */
async function send(tx: Tx, plans: readonly Plan[]): Promise<void> {
  let chain = plans
  while (chain.length > 0) {
    const sent = chain.flatMap((plan) =>
      plan.legs.map((leg, index) => ({ plan, leg, id: plan.idOf(index) }))
    )
    const answers = await inOneRequest(
      tigerBeetle.createTransfers(
        sent.map(({ leg, id }, index) => ({
          ...leg,
          id,
          flags:
            index < sent.length - 1 ? TransferFlags.linked : TransferFlags.none,
        }))
      )
    )
    if (
      answers.length === sent.length &&
      answers.every(({ status }) => status === created)
    ) {
      return
    }

    // One leg breaks a chain, and the others only say that it broke
    const at = answers.findIndex(
      ({ status }) => status !== created && status !== linked_event_failed
    )
    if (at === -1) throw new Error('TigerBeetle did not say what broke a chain')
    const { status } = answers[at]
    const { plan, leg } = sent[at]

    if (status === exceeds_credits || status === exceeds_debits) {
      throw await shortOf(
        chain,
        plan,
        status === exceeds_credits
          ? leg.debit_account_id
          : leg.credit_account_id
      )
    }
    if (status === id_already_failed) {
      // This try was refused before, so it can never happen any more. Only
      // that makes it safe to begin the next: no two of them can both exist
      plan.attempt += 1
      if (plan.attempt < MAX_ATTEMPTS) continue
      throw new Error(
        `A ${plan.journal.kind} journal for ${plan.journal.reference} was refused ${MAX_ATTEMPTS} times`
      )
    }
    if (CreateTransferStatus[status].startsWith('exists')) {
      // The answer to an earlier send was lost, or a lost run's chain came
      // in since step 1. Reading again tells whether it is this journal
      chain = await notHeld(tx, chain)
      if (!chain.includes(plan)) continue
      // It is under another reference, which only a reversal can be
      throw new JournalConflictError(
        'ALREADY_REVERSED',
        `TigerBeetle holds another journal that undoes what ${plan.journal.kind} for ${plan.journal.reference} does`
      )
    }
    throw new Error(
      `TigerBeetle refused a transfer: ${CreateTransferStatus[status]}`
    )
  }
}

export const post: LedgerPort['post'] = async (tx, ...inputs) => {
  const journals = rebuilt(inputs)
  if (journals.length === 0) return []
  return tx.transaction(async (savepoint) => {
    const plans = await plansFor(savepoint, journals)
    const missing = new Set(await notHeld(savepoint, plans))
    await openAccounts([...missing])
    const { results, added } = await register(savepoint, plans)
    // The last thing done, so that nothing here can fail once it is in. What
    // the register had is never sent: it was in TigerBeetle when it was
    // written there, and health() tells when that is no longer so
    await send(
      savepoint,
      added.filter((plan) => missing.has(plan))
    )
    return results
  })
}

/**
 * TigerBeetle can hold more under the same reference, and that is no error
 * here: a lost run may have undone these already. The post that follows
 * names those journals, and finds them.
 */
export const posted: LedgerPort['posted'] = async (tx, ...inputs) => {
  const journals = rebuilt(inputs)
  if (journals.length === 0) return []
  return tx.transaction(async (savepoint) => {
    const plans = await plansFor(savepoint, journals)
    const held = await heldFor(plans)
    const found = plans.filter((plan) => isHeld(plan, held))
    await register(savepoint, found)
    return found.map(({ journal }) => journal)
  })
}
