import 'server-only'

import { getAsset } from '~domain/money/assets'
import { formatDecimal, parseDecimal } from '~domain/money/decimal'
import { fillAmountFor } from '~domain/orders/fills'
import {
  DAY_MS,
  signedAmount,
  utcDayStart,
  type BankDirection,
  type BankLineKind,
  type BankStatement,
  type BankStatementLine,
} from '~domain/reconciliation/statement'

import { mockBrokerOrderAt, type MockBrokerOrder } from '../broker/mock'
import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import {
  defineMagicAmounts,
  mockSettlement,
  mockSettleSeconds,
  mockStore,
  type MockStoreOptions,
} from '../mock'
import { mockLateReturn, type MockRailsTransfer } from '../rails/mock'
import type { StatementsPort } from './port'

/**
 * What the bank gets wrong on its statement, by the cents of a deposit
 * or a payout. The transfer itself goes well. Any other amount is
 * booked as it happened. Cash for share orders is always right: its
 * cents follow the market, and a fault there would come at random.
 *
 * docs/providers/statements.md prints this table, and a test keeps the
 * two in step and apart from the endings of the rails and of screening.
 */
export const statementOutcomes = defineMagicAmounts([
  {
    endsWith: '18',
    outcome: 'fee_taken',
    description:
      'The bank keeps a fee of 1.00: it books 1.00 less of a deposit and 1.00 more of a payout. From 2.00 up',
  },
  {
    endsWith: '19',
    outcome: 'never_booked',
    description: 'The line is on no statement',
  },
  {
    endsWith: '21',
    outcome: 'booked_twice',
    description: 'The bank books the line twice',
  },
  {
    endsWith: '22',
    outcome: 'no_reference',
    description: 'The line has no reference, so nothing says what it is',
  },
  {
    endsWith: '23',
    outcome: 'booked_late',
    description: 'The bank books the line a day later',
  },
])

/** How long after the end of a day its statement comes out. */
export const MOCK_STATEMENT_DELAY_MS = 10 * 60 * 1000

const FEE = 1_00n
const USD = getAsset('USD').scale

const usd = (cents: bigint) => formatDecimal(cents, USD)
const cents = (text: string) => parseDecimal(text, USD, { signed: true })

/** What the mock keeps, as plain JSON: three kinds of record in one list. */
type StoredLine = Omit<BankStatementLine, 'amount' | 'bookedAt'> & {
  amount: string
  bookedAt: string
}
interface StoredStatement {
  sequence: number
  periodStart: string
  periodEnd: string
  opening: string
  closing: string
  lines: StoredLine[]
}
type Stored =
  | { type: 'account'; openedOn: string }
  | { type: 'line'; line: StoredLine }
  | { type: 'statement'; statement: StoredStatement }

const storeLine = (line: BankStatementLine): StoredLine => ({
  ...line,
  amount: usd(line.amount),
  bookedAt: line.bookedAt.toISOString(),
})
const readLine = (line: StoredLine): BankStatementLine => ({
  ...line,
  amount: cents(line.amount),
  bookedAt: new Date(line.bookedAt),
})
const statementId = (sequence: number) =>
  `mock_stmt_${String(sequence).padStart(6, '0')}`
const readStatement = (stored: StoredStatement): BankStatement => ({
  id: statementId(stored.sequence),
  sequence: stored.sequence,
  asset: 'USD',
  periodStart: new Date(stored.periodStart),
  periodEnd: new Date(stored.periodEnd),
  opening: cents(stored.opening),
  closing: cents(stored.closing),
  lines: stored.lines.map(readLine),
})

/** One movement of a bank transfer, before the bank writes it down. */
function transferLines(
  reference: string,
  transfer: MockRailsTransfer,
  now: Date,
  delaySeconds: number
): BankStatementLine[] {
  const { settled, settlesAt } = mockSettlement({
    submittedAt: new Date(transfer.submittedAt),
    now,
    delaySeconds,
  })
  if (!settled) return []
  const amount = cents(transfer.amount)
  const deposit = transfer.direction === 'deposit'
  const line = (
    part: string,
    over: Pick<BankStatementLine, 'direction' | 'kind' | 'bookedAt'>
  ): BankStatementLine => ({
    id: `${reference}_${part}`,
    amount,
    valueDate: over.bookedAt.toISOString().slice(0, 10),
    providerReference: reference,
    ourReference: transfer.transferId,
    description:
      over.kind === 'return'
        ? 'Returned payment'
        : deposit
          ? 'Incoming payment'
          : 'Outgoing payment',
    ...over,
  })
  const there = line('1', {
    direction: deposit ? 'in' : 'out',
    kind: deposit ? 'deposit' : 'payout',
    bookedAt: settlesAt,
  })
  const back = (bookedAt: Date) =>
    line('2', { direction: deposit ? 'out' : 'in', kind: 'return', bookedAt })

  if (transfer.outcome === 'returned') return [there, back(settlesAt)]
  if (transfer.outcome === 'returned_late' && transfer.settledReportedAt) {
    const late = mockLateReturn(new Date(transfer.settledReportedAt), now)
    return late.settled ? [there, back(late.settlesAt)] : [there]
  }

  switch (statementOutcomes.outcomeOf(amount)) {
    case 'fee_taken':
      if (amount < 2n * FEE) return [there]
      return [{ ...there, amount: deposit ? amount - FEE : amount + FEE }]
    case 'never_booked':
      return []
    case 'booked_twice':
      return [there, { ...there, id: `${reference}_1_again` }]
    case 'no_reference':
      return [{ ...there, providerReference: null, ourReference: null }]
    case 'booked_late': {
      const bookedAt = new Date(settlesAt.getTime() + DAY_MS)
      return [line('1', { ...there, bookedAt })]
    }
    default:
      return [there]
  }
}

/** The cash of an order's fills. A fill of no cents moves none. */
function orderLines(
  reference: string,
  order: MockBrokerOrder,
  now: Date,
  delaySeconds: number
): BankStatementLine[] {
  const { fills } = mockBrokerOrderAt(reference, order, now, delaySeconds)
  let recorded = 0n
  return fills.flatMap((fill, index): BankStatementLine[] => {
    const amount = fillAmountFor({
      side: order.side,
      symbol: order.symbol,
      fills: fills.slice(0, index + 1),
      recorded,
    })
    recorded += amount
    if (amount === 0n) return []
    return [
      {
        id: `${fill.fillId}_cash`,
        direction: order.side === 'buy' ? 'out' : 'in',
        amount,
        kind: 'broker_settlement',
        bookedAt: fill.executedAt,
        valueDate: fill.executedAt.toISOString().slice(0, 10),
        providerReference: fill.fillId,
        ourReference: order.orderId,
        description: 'Broker settlement',
      },
    ]
  })
}

/** What the mock bank and the mock broker were handed, by reference. */
export interface MockHandedOver {
  transfers: readonly { reference: string; data: MockRailsTransfer }[]
  orders: readonly { reference: string; data: MockBrokerOrder }[]
}

/** Everything of it that the bank booked by `now`. */
const bookedOf = (
  { transfers, orders }: MockHandedOver,
  now: Date,
  delaySeconds: number
): BankStatementLine[] => [
  ...transfers.flatMap(({ reference, data }) =>
    transferLines(reference, data, now, delaySeconds)
  ),
  ...orders.flatMap(({ reference, data }) =>
    orderLines(reference, data, now, delaySeconds)
  ),
]

/** The statement of the day that begins at `start`, from all that is booked. */
function statementOf(
  day: { sequence: number; start: Date; opening: bigint },
  booked: readonly BankStatementLine[]
): StoredStatement {
  const { sequence, start, opening } = day
  const end = new Date(start.getTime() + DAY_MS)
  const lines = booked
    // A fill or a return that came after the day is not on it
    .filter((line) => line.bookedAt >= start && line.bookedAt < end)
    .sort(
      (a, b) =>
        a.bookedAt.getTime() - b.bookedAt.getTime() || (a.id < b.id ? -1 : 1)
    )
  const closing = lines.reduce((sum, line) => sum + signedAmount(line), opening)
  return {
    sequence,
    periodStart: start.toISOString(),
    periodEnd: end.toISOString(),
    opening: usd(opening),
    closing: usd(closing),
    lines: lines.map(storeLine),
  }
}

/** Whether the statement of the day that begins at `start` is out. */
const isOut = (start: Date, now: Date) =>
  now.getTime() >= start.getTime() + DAY_MS + MOCK_STATEMENT_DELAY_MS

/** What the mock keeps under a key of its own, so that it is kept once. */
interface KeptOnce {
  reference: string
  idempotencyKey: string
  data: Stored
}
const accountRecord = (openedOn: Date): KeptOnce => ({
  reference: 'mock_account',
  idempotencyKey: 'account',
  data: { type: 'account', openedOn: openedOn.toISOString() },
})
const statementRecord = (statement: StoredStatement): KeptOnce => ({
  reference: statementId(statement.sequence),
  idempotencyKey: `statement:${statement.sequence}`,
  data: { type: 'statement', statement },
})

/**
 * Every statement that is out by `now`, worked out at once, and what the
 * mock keeps of them. They are the ones nextStatement would have given, had
 * it been asked for each. For the past that the demo's world begins with:
 * it has a hundred of them.
 */
export function mockStatementsBy(
  now: Date,
  handed: MockHandedOver,
  delaySeconds: number = mockSettleSeconds()
): { statements: BankStatement[]; records: KeptOnce[] } {
  const booked = bookedOf(handed, now, delaySeconds)
  const first = [...handed.transfers, ...handed.orders].reduce(
    (earliest, { data }) =>
      Math.min(earliest, new Date(data.submittedAt).getTime()),
    now.getTime()
  )
  const openedOn = utcDayStart(new Date(first))
  const published: StoredStatement[] = []
  for (let start = openedOn; isOut(start, now);) {
    const opening = cents(published.at(-1)?.closing ?? '0.00')
    const sequence = published.length + 1
    published.push(statementOf({ sequence, start, opening }, booked))
    start = new Date(start.getTime() + DAY_MS)
  }
  return {
    statements: published.map(readStatement),
    records: [accountRecord(openedOn), ...published.map(statementRecord)],
  }
}

export interface MockLineInput {
  direction: BankDirection
  amount: bigint
  bookedAt: Date
  kind?: BankLineKind
  providerReference?: string | null
  ourReference?: string | null
  description?: string
}

export interface MockStatements extends StatementsPort {
  sandbox: {
    /**
     * Has the bank book a line nothing in the app asked for, on a day
     * whose statement is not out yet.
     */
    addLine(input: MockLineInput): Promise<{ id: string }>
  }
}

/**
 * The statements of a bank that runs inside the app. A statement covers
 * a day in UTC and comes out ten minutes after it ends.
 *
 * It is written from what the mock bank and the mock broker remember,
 * and **never from the ledger or the app's transfers and orders**: a
 * bank that copied the ledger would always agree with it. A statement
 * is kept as it came out, so asking again gets the same one.
 */
export function createMockStatements(
  options: MockStoreOptions = {}
): MockStatements {
  const kept = mockStore<Stored>('statements', options)
  const rails = mockStore<MockRailsTransfer>('rails', options)
  const broker = mockStore<MockBrokerOrder>('broker', options)

  /** A statement that is out, by its number. */
  async function published(sequence: number): Promise<BankStatement | null> {
    const record = await kept.get(statementId(sequence))
    return record?.data.type === 'statement'
      ? readStatement(record.data.statement)
      : null
  }

  /** Every transfer the bank took, without its counts of failed tries. */
  const transfers = async () =>
    (await rails.list()).filter(({ data }) => data.submittedAt !== undefined)

  /**
   * The first day of the account: the day it was first asked about, or
   * the day of the first thing it was handed, if that was earlier.
   */
  async function openedOn(now: Date): Promise<Date> {
    const times = [
      now,
      ...[...(await transfers()), ...(await broker.list())].map(
        ({ data }) => new Date(data.submittedAt)
      ),
      ...(await kept.list()).flatMap(({ data }) =>
        data.type === 'line' ? [new Date(data.line.bookedAt)] : []
      ),
    ]
    const first = new Date(Math.min(...times.map((time) => time.getTime())))
    const { data } = await kept.create(accountRecord(utcDayStart(first)))
    if (data.type !== 'account') throw new Error('Not the account')
    return new Date(data.openedOn)
  }

  return {
    async nextStatement({ afterSequence, now }) {
      const sequence = (afterSequence ?? 0) + 1
      const out = await published(sequence)
      if (out) return out

      const before = sequence === 1 ? null : await published(sequence - 1)
      if (sequence > 1 && !before) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'statements',
          message: `The mock bank has no statement ${sequence - 1}`,
        })
      }
      const start = before?.periodEnd ?? (await openedOn(now))
      if (!isOut(start, now)) return null

      const handed = {
        transfers: await transfers(),
        orders: await broker.list(),
      }
      const booked = [
        ...bookedOf(handed, now, mockSettleSeconds()),
        ...(await kept.list()).flatMap(({ data }) =>
          data.type === 'line' ? [readLine(data.line)] : []
        ),
      ]
      const opening = before?.closing ?? 0n
      // Of two asked at once, the second gets what the first one kept
      const { data } = await kept.create(
        statementRecord(statementOf({ sequence, start, opening }, booked))
      )
      if (data.type !== 'statement') throw new Error('Not a statement')
      return readStatement(data.statement)
    },

    sandbox: {
      async addLine(input) {
        const id = `mock_line_${crypto.randomUUID()}`
        await kept.create({
          reference: id,
          data: {
            type: 'line',
            line: storeLine({
              id,
              direction: input.direction,
              amount: input.amount,
              kind: input.kind ?? 'other',
              bookedAt: input.bookedAt,
              valueDate: input.bookedAt.toISOString().slice(0, 10),
              providerReference: input.providerReference ?? null,
              ourReference: input.ourReference ?? null,
              description: input.description ?? null,
            }),
          },
        })
        return { id }
      },
    },
  }
}
