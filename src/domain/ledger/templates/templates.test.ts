import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { InstrumentSymbol } from '../../money/assets'
import { customerAccountCode, PLATFORM_ACCOUNTS } from '../accounts'
import { createBook, InsufficientBalanceError, type Book } from '../book'
import { LedgerError, netByAsset, type Journal } from '../journal'
import {
  acusdFor,
  burnConfirmed,
  burnLocked,
  burnReserved,
  burnSubmitted,
  buyFilled,
  buyLocked,
  buyReleased,
  depositInitiated,
  depositSettled,
  mintAccepted,
  mintConfirmed,
  mintLocked,
  mintReserved,
  mintSubmitted,
  sellFilled,
  sellLocked,
  sellReleased,
  tradeSettled,
  withdrawalLocked,
  withdrawalSettled,
  type Template,
} from './index'

const customerId = '0193a5b0-7c1e-7d3a-9f4e-2b6c8d0e1f2a'
const customer = customerAccountCode(customerId)
const { bank, reserve, circulation, external, broker, clearing } =
  PLATFORM_ACCOUNTS

const ids = fc.uuid()
const cents = fc.bigInt({ min: 1n, max: 10n ** 12n })
const symbols = fc.constantFrom<InstrumentSymbol>('ACME', 'NOVA', 'ORBT')
const quantities = fc.bigInt({ min: 1n, max: 10n ** 10n })

const deposits = fc.record({ transferId: ids, customerId: ids, amount: cents })
const withdrawals = fc.record({
  transferId: ids,
  customerId: ids,
  asset: fc.constantFrom('USD' as const, 'ACUSD' as const),
  amount: cents,
})
const conversions = fc.record({
  conversionId: ids,
  customerId: ids,
  usdAmount: cents,
})
const buyLocks = fc.record({ orderId: ids, customerId: ids, amount: cents })
const sellLocks = fc.record({
  orderId: ids,
  customerId: ids,
  symbol: symbols,
  quantity: quantities,
})
// The order flow works out a fill's cents, and they can be zero
const fills = fc.record({
  fillId: ids,
  customerId: ids,
  symbol: symbols,
  quantity: fc.bigInt({ min: 1_000_000n, max: 10n ** 10n }),
  amount: fc.bigInt({ min: 0n, max: 10n ** 12n }),
})

const settlements = fc.record({
  fillId: ids,
  side: fc.constantFrom('buy' as const, 'sell' as const),
  amount: cents,
})

// Every template with an arbitrary for its input
const cases: [string, Template<never>, fc.Arbitrary<unknown>][] = [
  ['deposit.initiated', depositInitiated as Template<never>, deposits],
  ['deposit.settled', depositSettled as Template<never>, deposits],
  ['withdrawal.locked', withdrawalLocked as Template<never>, withdrawals],
  ['withdrawal.settled', withdrawalSettled as Template<never>, withdrawals],
  ['conversion.mint.locked', mintLocked as Template<never>, conversions],
  ['conversion.mint.reserved', mintReserved as Template<never>, conversions],
  ['conversion.mint.submitted', mintSubmitted as Template<never>, conversions],
  ['conversion.mint.confirmed', mintConfirmed as Template<never>, conversions],
  ['conversion.burn.locked', burnLocked as Template<never>, conversions],
  ['conversion.burn.reserved', burnReserved as Template<never>, conversions],
  ['conversion.burn.submitted', burnSubmitted as Template<never>, conversions],
  ['conversion.burn.confirmed', burnConfirmed as Template<never>, conversions],
  ['trade.buy.locked', buyLocked as Template<never>, buyLocks],
  ['trade.buy.filled', buyFilled as Template<never>, fills],
  ['trade.buy.released', buyReleased as Template<never>, buyLocks],
  ['trade.sell.locked', sellLocked as Template<never>, sellLocks],
  ['trade.sell.filled', sellFilled as Template<never>, fills],
  ['trade.sell.released', sellReleased as Template<never>, sellLocks],
  ['trade.settled', tradeSettled as Template<never>, settlements],
]

/** Posts journals to a fresh book that starts with the given dollars. */
function bookWith(usd: bigint): Book {
  const book = createBook()
  if (usd > 0n) {
    const funding = { transferId: 'funding', customerId, amount: usd }
    book.apply(depositInitiated(funding))
    book.apply(depositSettled(funding))
  }
  return book
}

const applyAll = (book: Book, journals: Journal[]) =>
  journals.forEach((journal) => book.apply(journal))

const snapshot = (book: Book) => Object.fromEntries(book.balances())

const expectBalanced = (book: Book) => {
  for (const net of book.netByAsset().values()) expect(net).toBe(0n)
}

describe('every template', () => {
  it('is listed here', () => {
    expect(new Set(cases.map(([kind]) => kind)).size).toBe(19)
    for (const [kind, template] of cases) expect(template.kind).toBe(kind)
  })

  it.each(cases)('%s balances for any input', (kind, template, inputs) => {
    fc.assert(
      fc.property(inputs, (input) => {
        const journal = template(input as never)
        expect(journal.kind).toBe(kind)
        expect(journal.entries.length).toBeGreaterThanOrEqual(2)
        for (const net of netByAsset(journal.entries).values()) {
          expect(net).toBe(0n)
        }
      })
    )
  })

  it.each(cases)(
    '%s has a revert that cancels it',
    (kind, template, inputs) => {
      fc.assert(
        fc.property(inputs, (input) => {
          const journal = template(input as never)
          const revert = template.revert(input as never)
          expect(revert.kind).toBe(`${kind}.reverted`)
          expect(revert.reverses).toBe(journal.uniqHash)
          expect(revert.reference).toBe(journal.reference)

          // A book that allows any balance, so only the arithmetic is tested
          const book = createBook((code) => ({
            code,
            kind: 'platform',
            normalSide: 'credit',
            allowNegative: true,
            name: code,
          }))
          book.apply(journal)
          book.apply(revert)
          expect(book.balances().size).toBe(0)
        })
      )
    }
  )

  it.each(cases)(
    '%s gives the same hash for the same input',
    (_, template, inputs) => {
      fc.assert(
        fc.property(inputs, (input) => {
          expect(template(input as never).uniqHash).toBe(
            template({ ...(input as object) } as never).uniqHash
          )
        })
      )
    }
  )

  it('refuses a zero or negative amount', () => {
    const attempt = (amount: bigint) => () =>
      depositInitiated({ transferId: 't', customerId, amount })
    expect(attempt(0n)).toThrow(LedgerError)
    expect(attempt(-5n)).toThrow(LedgerError)
  })
})

describe('deposit', () => {
  it('is pending first, then available on both sides', () => {
    const input = { transferId: 'trf_1', customerId, amount: 120_000n }
    const book = createBook()

    book.apply(depositInitiated(input))
    expect(book.balance(customer, 'USD', 'pending')).toBe(120_000n)
    expect(book.balance(customer, 'USD', 'available')).toBe(0n)
    expect(book.balance(bank.code, 'USD', 'pending')).toBe(120_000n)

    book.apply(depositSettled(input))
    expect(snapshot(book)).toEqual({
      [`${customer}|USD|available`]: 120_000n,
      [`${bank.code}|USD|available`]: 120_000n,
    })
    expectBalanced(book)
  })

  it('leaves nothing behind when the bank returns it before it settles', () => {
    const input = { transferId: 'trf_1', customerId, amount: 120_000n }
    const book = createBook()
    book.apply(depositInitiated(input))
    book.apply(depositInitiated.revert(input))
    expect(snapshot(book)).toEqual({})
  })

  it('cannot settle twice', () => {
    const input = { transferId: 'trf_1', customerId, amount: 120_000n }
    const book = createBook()
    book.apply(depositInitiated(input))
    book.apply(depositSettled(input))
    expect(() => book.apply(depositSettled(input))).toThrow(
      InsufficientBalanceError
    )
  })

  it('cannot be clawed back once the customer has spent it', () => {
    const input = { transferId: 'trf_1', customerId, amount: 120_000n }
    const book = createBook()
    book.apply(depositInitiated(input))
    book.apply(depositSettled(input))
    book.apply(
      withdrawalLocked({
        transferId: 'trf_2',
        customerId,
        asset: 'USD',
        amount: 100_000n,
      })
    )
    // The return has to wait for a decision; the ledger will not go negative
    expect(() => book.apply(depositSettled.revert(input))).toThrow(
      InsufficientBalanceError
    )
  })
})

describe('withdrawal', () => {
  const input = {
    transferId: 'trf_9',
    customerId,
    asset: 'USD',
    amount: 25_000n,
  } as const

  it('locks, then leaves through the bank', () => {
    const book = bookWith(100_000n)
    book.apply(withdrawalLocked(input))
    expect(book.balance(customer, 'USD', 'available')).toBe(75_000n)
    expect(book.balance(customer, 'USD', 'locked')).toBe(25_000n)

    book.apply(withdrawalSettled(input))
    expect(snapshot(book)).toEqual({
      [`${customer}|USD|available`]: 75_000n,
      [`${bank.code}|USD|available`]: 75_000n,
    })
    expectBalanced(book)
  })

  it('gives the lock back when it fails', () => {
    const book = bookWith(100_000n)
    const before = snapshot(book)
    book.apply(withdrawalLocked(input))
    book.apply(withdrawalLocked.revert(input))
    expect(snapshot(book)).toEqual(before)
  })

  it('cannot lock more than is available', () => {
    const book = bookWith(10_000n)
    expect(() => book.apply(withdrawalLocked(input))).toThrow(
      InsufficientBalanceError
    )
    expect(book.balance(customer, 'USD', 'available')).toBe(10_000n)
  })

  it('cannot settle what was never locked', () => {
    const book = bookWith(100_000n)
    expect(() => book.apply(withdrawalSettled(input))).toThrow(
      InsufficientBalanceError
    )
  })

  it('sends ACUSD to an outside address without changing the supply', () => {
    const book = bookWith(100_000n)
    const conversion = { conversionId: 'cnv_1', customerId, usdAmount: 60_000n }
    applyAll(book, [
      mintLocked(conversion),
      mintReserved(conversion),
      mintSubmitted(conversion),
      mintConfirmed(conversion),
    ])
    const onchain = {
      transferId: 'trf_10',
      customerId,
      asset: 'ACUSD',
      amount: 250_000_000n,
    } as const
    book.apply(withdrawalLocked(onchain))
    book.apply(withdrawalSettled(onchain))

    expect(book.balance(customer, 'ACUSD', 'available')).toBe(350_000_000n)
    expect(book.balance(external.code, 'ACUSD', 'circulation')).toBe(
      250_000_000n
    )
    expect(book.balance(circulation.code, 'ACUSD', 'circulation')).toBe(
      600_000_000n
    )
    expectBalanced(book)
  })
})

describe('conversion', () => {
  const input = { conversionId: 'cnv_1', customerId, usdAmount: 60_000n }
  const mint = [mintLocked, mintReserved, mintSubmitted, mintConfirmed]
  const burn = [burnLocked, burnReserved, burnSubmitted, burnConfirmed]

  it('prices ACUSD one to one, exactly', () => {
    expect(acusdFor(1n)).toBe(10_000n)
    expect(acusdFor(60_000n)).toBe(600_000_000n)
  })

  it('mints: dollars become reserve, ACUSD becomes available', () => {
    const book = bookWith(100_000n)
    applyAll(
      book,
      mint.map((step) => step(input))
    )
    expect(snapshot(book)).toEqual({
      [`${customer}|USD|available`]: 40_000n,
      [`${customer}|ACUSD|available`]: 600_000_000n,
      [`${bank.code}|USD|available`]: 100_000n,
      [`${reserve.code}|USD|reserved`]: 60_000n,
      [`${circulation.code}|ACUSD|circulation`]: 600_000_000n,
    })
    expectBalanced(book)
  })

  it('shows the ACUSD as due, not available, until the chain confirms', () => {
    const book = bookWith(100_000n)
    applyAll(
      book,
      mint.slice(0, 3).map((step) => step(input))
    )
    expect(book.balance(customer, 'ACUSD', 'available')).toBe(0n)
    expect(book.balance(customer, 'ACUSD', 'due')).toBe(600_000_000n)
    expect(book.balance(circulation.code, 'ACUSD', 'pending')).toBe(
      600_000_000n
    )
    expect(book.balance(circulation.code, 'ACUSD', 'circulation')).toBe(0n)
  })

  it('burns: ACUSD is destroyed, the reserve pays the customer', () => {
    const book = bookWith(100_000n)
    applyAll(
      book,
      mint.map((step) => step(input))
    )
    const back = { conversionId: 'cnv_2', customerId, usdAmount: 25_000n }
    applyAll(
      book,
      burn.map((step) => step(back))
    )
    expect(snapshot(book)).toEqual({
      [`${customer}|USD|available`]: 65_000n,
      [`${customer}|ACUSD|available`]: 350_000_000n,
      [`${bank.code}|USD|available`]: 100_000n,
      [`${reserve.code}|USD|reserved`]: 35_000n,
      [`${circulation.code}|ACUSD|circulation`]: 350_000_000n,
    })
    expectBalanced(book)
  })

  it.each([1, 2, 3, 4])(
    'a mint that fails after step %i unwinds to where it started',
    (steps) => {
      const book = bookWith(100_000n)
      const before = snapshot(book)
      const done = mint.slice(0, steps)
      applyAll(
        book,
        done.map((step) => step(input))
      )
      applyAll(
        book,
        done.reverse().map((step) => step.revert(input))
      )
      expect(snapshot(book)).toEqual(before)
    }
  )

  it.each([1, 2, 3, 4])(
    'a burn that fails after step %i unwinds to where it started',
    (steps) => {
      const book = bookWith(100_000n)
      applyAll(
        book,
        mint.map((step) => step(input))
      )
      const before = snapshot(book)
      const back = { conversionId: 'cnv_2', customerId, usdAmount: 25_000n }
      const done = burn.slice(0, steps)
      applyAll(
        book,
        done.map((step) => step(back))
      )
      applyAll(
        book,
        [...done].reverse().map((step) => step.revert(back))
      )
      expect(snapshot(book)).toEqual(before)
    }
  )

  it('cannot burn more than was minted', () => {
    const book = bookWith(100_000n)
    applyAll(
      book,
      mint.map((step) => step(input))
    )
    const tooMuch = { conversionId: 'cnv_3', customerId, usdAmount: 60_001n }
    expect(() => book.apply(burnLocked(tooMuch))).toThrow(
      InsufficientBalanceError
    )
    expect(() => book.apply(burnReserved(tooMuch))).toThrow(
      InsufficientBalanceError
    )
  })

  it('keeps the reserve equal to the supply after any finished conversions', () => {
    const steps = fc.array(
      fc.record({
        mint: fc.boolean(),
        usdAmount: fc.bigInt({ min: 1n, max: 50_000n }),
        // How many of the four steps run before it fails; 4 means success
        reached: fc.integer({ min: 1, max: 4 }),
      }),
      { maxLength: 30 }
    )
    fc.assert(
      fc.property(steps, (list) => {
        const book = bookWith(1_000_000n)
        list.forEach(({ mint: isMint, usdAmount, reached }, index) => {
          const flow = isMint ? mint : burn
          const conversion = {
            conversionId: `cnv_${index}`,
            customerId,
            usdAmount,
          }
          const done: typeof flow = []
          try {
            for (const step of flow.slice(0, reached)) {
              book.apply(step(conversion))
              done.push(step)
            }
          } catch (error) {
            if (!(error instanceof InsufficientBalanceError)) throw error
          }
          if (done.length < 4) {
            for (const step of [...done].reverse()) {
              book.apply(step.revert(conversion))
            }
          }
        })

        const reserved = book.balance(reserve.code, 'USD', 'reserved')
        const supply = book.balance(circulation.code, 'ACUSD', 'circulation')
        expect(acusdFor(reserved)).toBe(supply)
        expect(book.balance(reserve.code, 'USD', 'due')).toBe(0n)
        expect(book.balance(circulation.code, 'ACUSD', 'pending')).toBe(0n)
        expect(book.balance(customer, 'ACUSD', 'available')).toBe(supply)
        expectBalanced(book)
      })
    )
  })
})

describe('trade', () => {
  const fill = (fillId: string, quantity: bigint, amount: bigint) => ({
    fillId,
    customerId,
    symbol: 'ACME' as const,
    quantity,
    amount,
  })

  it('buys: lock, fill in parts, release the rest', () => {
    const book = bookWith(100_000n)
    const order = { orderId: 'ord_1', customerId, amount: 50_000n }
    book.apply(buyLocked(order))

    // 1.5 shares at 123.4567, then 0.5 at 124.0000: 185.18505 rounds
    // up to 185.19, and the two together come to 247.19
    const first = fill('fil_1', 1_500_000n, 18_519n)
    const second = fill('fil_2', 500_000n, 6_200n)
    book.apply(buyFilled(first))
    book.apply(buyFilled(second))

    const cost = 18_519n + 6_200n
    expect(book.balance(customer, 'USD', 'locked')).toBe(50_000n - cost)
    book.apply(buyReleased({ ...order, amount: 50_000n - cost }))

    expect(snapshot(book)).toEqual({
      [`${customer}|USD|available`]: 100_000n - cost,
      [`${customer}|ACME|available`]: 2_000_000n,
      [`${bank.code}|USD|available`]: 100_000n,
      [`${broker.code}|ACME|available`]: 2_000_000n,
      // The platform owes the broker for the fills
      [`${clearing.code}|USD|due`]: -cost,
    })
    expectBalanced(book)
  })

  it('sells: lock shares, fill, release the rest', () => {
    const book = bookWith(100_000n)
    book.apply(buyLocked({ orderId: 'ord_1', customerId, amount: 30_000n }))
    // Two shares at 100.0000
    book.apply(buyFilled(fill('fil_1', 2_000_000n, 20_000n)))
    book.apply(buyReleased({ orderId: 'ord_1', customerId, amount: 10_000n }))

    const order = {
      orderId: 'ord_2',
      customerId,
      symbol: 'ACME',
      quantity: 2_000_000n,
    } as const
    book.apply(sellLocked(order))
    expect(book.balance(customer, 'ACME', 'available')).toBe(0n)

    // 0.333333 shares at 100.0001 is worth 33.33336..., paid as 33.33
    book.apply(sellFilled(fill('fil_2', 333_333n, 3_333n)))
    book.apply(sellReleased({ ...order, quantity: 2_000_000n - 333_333n }))

    expect(snapshot(book)).toEqual({
      [`${customer}|USD|available`]: 80_000n + 3_333n,
      [`${customer}|ACME|available`]: 1_666_667n,
      [`${bank.code}|USD|available`]: 100_000n,
      [`${broker.code}|ACME|available`]: 1_666_667n,
      [`${clearing.code}|USD|due`]: -20_000n + 3_333n,
    })
    expectBalanced(book)
  })

  it('settles a buy: the platform pays the broker out of the bank', () => {
    const book = bookWith(100_000n)
    book.apply(buyLocked({ orderId: 'ord_1', customerId, amount: 20_000n }))
    book.apply(buyFilled(fill('fil_1', 2_000_000n, 20_000n)))
    expect(book.balance(clearing.code, 'USD', 'due')).toBe(-20_000n)

    book.apply(tradeSettled({ fillId: 'fil_1', side: 'buy', amount: 20_000n }))

    // Clearing is square, and the bank holds the customer's rest
    expect(book.balance(clearing.code, 'USD', 'due')).toBe(0n)
    expect(book.balance(bank.code, 'USD', 'available')).toBe(80_000n)
    expectBalanced(book)
  })

  it('settles a sell: the broker pays the platform into the bank', () => {
    const book = bookWith(100_000n)
    book.apply(buyLocked({ orderId: 'ord_1', customerId, amount: 20_000n }))
    book.apply(buyFilled(fill('fil_1', 2_000_000n, 20_000n)))
    book.apply(tradeSettled({ fillId: 'fil_1', side: 'buy', amount: 20_000n }))
    book.apply(
      sellLocked({
        orderId: 'ord_2',
        customerId,
        symbol: 'ACME',
        quantity: 2_000_000n,
      })
    )
    book.apply(sellFilled(fill('fil_2', 2_000_000n, 30_000n)))
    expect(book.balance(clearing.code, 'USD', 'due')).toBe(30_000n)

    book.apply(tradeSettled({ fillId: 'fil_2', side: 'sell', amount: 30_000n }))

    expect(book.balance(clearing.code, 'USD', 'due')).toBe(0n)
    // The customer's 100 and 50 of gain, all at the bank
    expect(book.balance(bank.code, 'USD', 'available')).toBe(110_000n)
    expect(book.balance(customer, 'USD', 'available')).toBe(110_000n)
    expectBalanced(book)
  })

  it('cannot fill past the lock', () => {
    const book = bookWith(100_000n)
    book.apply(buyLocked({ orderId: 'ord_1', customerId, amount: 10_000n }))
    expect(() =>
      book.apply(buyFilled(fill('fil_1', 2_000_000n, 20_000n)))
    ).toThrow(InsufficientBalanceError)
    // Nothing moved, on either leg
    expect(book.balance(customer, 'USD', 'locked')).toBe(10_000n)
    expect(book.balance(customer, 'ACME', 'available')).toBe(0n)
  })

  it('cannot sell shares the customer does not have', () => {
    const book = bookWith(100_000n)
    expect(() =>
      book.apply(
        sellLocked({
          orderId: 'ord_1',
          customerId,
          symbol: 'ACME',
          quantity: 1n,
        })
      )
    ).toThrow(InsufficientBalanceError)
  })

  it('moves the cents it is given on the dollar legs of any fill', () => {
    fc.assert(
      fc.property(fills, (input) => {
        const dollars = (journal: Journal) =>
          journal.entries.filter((entry) => entry.asset === 'USD')
        for (const template of [buyFilled, sellFilled]) {
          const legs = dollars(template(input))
          if (input.amount === 0n) {
            expect(legs).toEqual([])
          } else {
            expect(legs.map((entry) => entry.amount)).toEqual([
              input.amount,
              input.amount,
            ])
          }
        }
      })
    )
  })

  it('records a fill worth no cents with its shares only', () => {
    const book = bookWith(100_000n)
    book.apply(buyLocked({ orderId: 'ord_1', customerId, amount: 1n }))
    book.apply(buyFilled(fill('fil_1', 1n, 0n)))
    expect(book.balance(customer, 'ACME', 'available')).toBe(1n)
    expect(book.balance(customer, 'USD', 'locked')).toBe(1n)

    const order = {
      orderId: 'ord_2',
      customerId,
      symbol: 'ACME',
      quantity: 1n,
    } as const
    book.apply(sellLocked(order))
    // A millionth of a share is worth less than a cent at any price here
    const sold = sellFilled(fill('fil_2', 1n, 0n))
    expect(sold.entries.map((entry) => entry.asset)).toEqual(['ACME', 'ACME'])
    book.apply(sold)
    expect(book.balance(customer, 'ACME', 'available')).toBe(0n)
    expect(book.balance(customer, 'USD', 'available')).toBe(100_000n - 1n)
    expectBalanced(book)
  })
})

describe('any sequence of journals', () => {
  it('keeps every balance within its rules and every asset balanced', () => {
    const operations = fc.array(
      fc.oneof(
        deposits.map((input) => [depositInitiated, input] as const),
        deposits.map((input) => [depositSettled, input] as const),
        withdrawals.map((input) => [withdrawalLocked, input] as const),
        withdrawals.map((input) => [withdrawalSettled, input] as const),
        conversions.map((input) => [mintLocked, input] as const),
        conversions.map((input) => [mintReserved, input] as const),
        conversions.map((input) => [mintSubmitted, input] as const),
        conversions.map((input) => [mintConfirmed, input] as const),
        conversions.map((input) => [burnLocked, input] as const),
        conversions.map((input) => [burnSubmitted, input] as const),
        buyLocks.map((input) => [buyLocked, input] as const),
        fills.map((input) => [buyFilled, input] as const),
        sellLocks.map((input) => [sellLocked, input] as const),
        fills.map((input) => [sellFilled, input] as const)
      ),
      { maxLength: 60 }
    )
    fc.assert(
      fc.property(operations, fc.boolean(), (list, revertToo) => {
        const book = bookWith(10n ** 11n)
        for (const [template, input] of list) {
          // One customer, so the sequence can build on itself
          const own = { ...input, customerId }
          const build = template as unknown as Template<typeof own>
          for (const journal of revertToo
            ? [build(own), build.revert(own)]
            : [build(own)]) {
            try {
              book.apply(journal)
            } catch (error) {
              if (!(error instanceof InsufficientBalanceError)) throw error
            }
          }
        }
        expectBalanced(book)
        for (const [key, amount] of book.balances()) {
          if (!key.startsWith(`${clearing.code}|`)) {
            expect(amount >= 0n).toBe(true)
          }
        }
      })
    )
  })
})

describe('mintAccepted', () => {
  const mint = { conversionId: 'cnv_1', customerId, usdAmount: 4_000n }

  it('is the reserve and the submit, in that order, as one step', () => {
    expect(mintAccepted(mint)).toEqual([
      mintReserved(mint),
      mintSubmitted(mint),
    ])
  })

  it('is undone by the two reverts, last first', () => {
    expect(mintAccepted.revert(mint)).toEqual([
      mintSubmitted.revert(mint),
      mintReserved.revert(mint),
    ])
  })

  it('keeps the customer whole and the reserve level with the supply', () => {
    const book = createBook()
    book.apply(
      depositInitiated({ transferId: 'd', customerId, amount: 4_000n })
    )
    book.apply(depositSettled({ transferId: 'd', customerId, amount: 4_000n }))
    book.apply(mintLocked(mint))
    for (const journal of mintAccepted(mint)) book.apply(journal)

    expect(book.balance(customer, 'USD', 'locked')).toBe(0n)
    expect(book.balance(customer, 'ACUSD', 'due')).toBe(acusdFor(4_000n))
    expect(book.balance(reserve.code, 'USD', 'reserved')).toBe(4_000n)
    expect(book.balance(circulation.code, 'ACUSD', 'pending')).toBe(
      acusdFor(4_000n)
    )
  })
})
