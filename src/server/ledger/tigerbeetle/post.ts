import 'server-only'

import type { Account, ErrorCodes, Transfer } from 'tigerbeetle-node'
import {
  CreateAccountStatus,
  CreateTransferStatus,
  TransferFlags,
} from 'tigerbeetle-node/dist/bindings.js'

import { balanceDelta } from '~domain/ledger/accounts'
import { ASSET_LEDGERS, journalCode, journalKind } from '~domain/ledger/codes'
import type { Entry, Journal } from '~domain/ledger/journal'
import { pairsOf, type PairSide } from '~domain/ledger/pairs'
import type { AssetCode } from '~domain/money/assets'
import type { Tx } from '~server/db/client'

import type { LedgerAccount } from '../accounts'
import { tigerBeetleNamespace } from '../choice'
import {
  InsufficientFundsError,
  JournalConflictError,
  LedgerAheadError,
  PostTooLargeError,
} from '../errors'
import type { LedgerPort, PostResult, RecordRef } from '../port'
import {
  accountsOf,
  insertEntries,
  insertJournal,
  rebuilt,
  registered,
  type Line,
} from '../register'
import { tigerBeetle } from './client'
import { accountIdOf, namespaceTag, transferIdOf, uuidToInt } from './ids'
import { accountRecord, balanceIn } from './records'
import {
  guardIdOf,
  guardOf,
  legsBehind,
  nextTurn,
  takeTurn,
  TURN_ACCOUNTS,
} from './turns'

/**
 * Posting to TigerBeetle, which has the last word on whether a journal
 * happened. Postgres keeps the register of them, in the caller's
 * transaction. The order is always the same:
 *
 *   1. write the register, and create the accounts it names in TigerBeetle
 *   2. take the next turn of the record (turns.ts)
 *   3. send the guard of that turn and what is new as one chain, which
 *      lands whole or not at all
 *
 * and then the caller commits. A run that is lost in between is asked for
 * again. It finds its turn taken, by itself, and moves nothing twice.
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

export async function plansFor(
  tx: Tx,
  namespace: string,
  journals: readonly Journal[]
): Promise<Plan[]> {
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

/**
 * Whether a journal is among those TigerBeetle holds, leg by leg. The
 * `linked` flag of a leg says where in a chain it was sent, so it is left
 * out. One of the same event with other amounts is another journal.
 */
function isHeld(
  { key, legs }: Plan,
  held: ReadonlyMap<string, Transfer[]>
): boolean {
  const there = held.get(key)
  return (
    there?.length === legs.length &&
    legs.every(
      (leg, index) =>
        leg.debit_account_id === there[index].debit_account_id &&
        leg.credit_account_id === there[index].credit_account_id &&
        leg.amount === there[index].amount
    )
  )
}

/**
 * What was posted under a turn: which of these journals, and the kinds of
 * any others. Null when the turn is free.
 */
export async function postedUnder(
  guardId: bigint,
  plans: readonly Plan[]
): Promise<{ found: Plan[]; others: string[] } | null> {
  const [taken] = await tigerBeetle.lookupTransfers([guardId])
  if (!taken) return null
  const legs = await legsBehind(taken)
  const held = Map.groupBy(legs, (leg) => keyOf(leg.user_data_128, leg.code))
  const found = plans.filter((plan) => isHeld(plan, held))
  for (const { key } of found) held.delete(key)
  return {
    found,
    others: [...held.values()].map(([leg]) => journalKind(leg.code)),
  }
}

/** Writes the journals that are not in the register yet, with their entries. */
export async function register(tx: Tx, plans: readonly Plan[]) {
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
  const records = new Map(
    [
      ...TURN_ACCOUNTS,
      ...plans.flatMap(({ lines }) => lines.map(({ record }) => record)),
    ].map((record) => [record.id, record])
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
 * Sends the journals as one chain behind the guard of the next turn, until
 * TigerBeetle has all of them or says why not. Every answer but `created`
 * for the whole chain means that none of it was written now.
 *
 * It ends only with a chain of its own, if need be a guard with nothing
 * behind it. That takes the turn which a run that was lost may have asked for
 * last, so nothing of it can land any more.
 */
async function send(
  tx: Tx,
  namespace: string,
  about: RecordRef,
  plans: readonly Plan[]
): Promise<void> {
  let left = plans
  let turn = await takeTurn(tx, about)
  for (;;) {
    const legs = left.flatMap((plan) =>
      plan.legs.map((leg, index) => ({ plan, leg, id: plan.idOf(index) }))
    )
    const guard = guardOf(namespace, about, turn, legs.length, {
      again: plans.length > 0 && left.length === 0,
    })
    const chain = [guard, ...legs.map(({ leg, id }) => ({ ...leg, id }))]
    const answers = await inOneRequest(
      tigerBeetle.createTransfers(
        chain.map((transfer, index) => ({
          ...transfer,
          flags:
            index < chain.length - 1
              ? TransferFlags.linked
              : TransferFlags.none,
        }))
      )
    )
    if (
      answers.length === chain.length &&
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
    const exists = CreateTransferStatus[status].startsWith('exists')

    if (at === 0 && exists) {
      // A lost run had this turn, or the answer to this very chain was lost.
      // What it posted is written in the register by now. The rest, which
      // that run may not have known of, goes under the turn after it
      const { found, others } = (await postedUnder(guard.id, left))!
      if (others.length > 0) {
        const wanted = left.map(({ journal }) => journal.kind)
        throw new LedgerAheadError(about, others, wanted)
      }
      left = left.filter((plan) => !found.includes(plan))
      turn = await takeTurn(tx, about)
      continue
    }
    if (at > 0) {
      const { plan, leg } = legs[at - 1]
      const { kind, reference } = plan.journal
      if (status === exceeds_credits || status === exceeds_debits) {
        throw await shortOf(
          left,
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
        // A request whose lock it is needs a new key by now (postNew)
        throw new JournalConflictError(
          'REFUSED_TOO_OFTEN',
          `A ${kind} journal for ${reference} was refused ${MAX_ATTEMPTS} times`
        )
      }
      if (exists) {
        // The turn was free, so nothing about this record has posted it
        throw new JournalConflictError(
          'OTHER_RECORD',
          `What ${kind} for ${reference} does was posted about another record`
        )
      }
    }
    throw new Error(
      `TigerBeetle refused a transfer: ${CreateTransferStatus[status]}`
    )
  }
}

export const post: LedgerPort['post'] = async (tx, about, ...inputs) => {
  const journals = rebuilt(inputs)
  return tx.transaction(async (savepoint) => {
    const namespace = await tigerBeetleNamespace(savepoint)
    const plans = await plansFor(savepoint, namespace, journals)
    const { results, added } = await register(savepoint, plans)
    await openAccounts(added)
    // The last thing done, so that nothing here can fail once it is in. What
    // the register had is never sent: it was in TigerBeetle when it was
    // written there, and health() tells when that is no longer so
    await send(savepoint, namespace, about, added)
    return results
  })
}

/**
 * Lost runs may have posted more about the record, and that is no error
 * here: one may have undone these already. The post that follows names those
 * journals, and finds them.
 */
export const posted: LedgerPort['posted'] = async (tx, about, ...inputs) => {
  const journals = rebuilt(inputs)
  return tx.transaction(async (savepoint) => {
    const namespace = await tigerBeetleNamespace(savepoint)
    const plans = await plansFor(savepoint, namespace, journals)
    for (;;) {
      const turn = await nextTurn(savepoint, about)
      const under = await postedUnder(guardIdOf(namespace, about, turn), plans)
      if (!under || under.others.length > 0) {
        return registered(savepoint, journals)
      }
      await takeTurn(savepoint, about)
      await register(savepoint, under.found)
    }
  })
}
