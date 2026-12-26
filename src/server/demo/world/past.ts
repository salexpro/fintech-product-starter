import 'server-only'

import type { InstrumentSymbol } from '~domain/money/assets'
import { DAY_MS } from '~domain/reconciliation/statement'

import { CHECKING, SAVINGS } from './acts'
import { DANA_DEPOSIT, fillingLimit, JORDAN_STORY, QUEUE_STORIES } from './cast'

/**
 * The thirteen weeks before the last days of the world, as data: who did
 * what, and when. Three customers have a life here. Five more have little
 * besides the money that their part in the last days needs. written.ts turns
 * it into the records the flows would have left.
 *
 * Every act is dated in days before a Friday, the last one before the
 * played days (worldTimeline), so a payday is a Friday whatever day the
 * reset runs on. Times are UTC, in the hours in which people in Europe and
 * in the Americas are both awake.
 *
 * No price is written down here. An order takes the price of its moment
 * from the simulated market, so what somebody is left with follows it. A
 * test makes sure that there is money for every act at any price the
 * market can reach (plan.test.ts): an act that found too little would stop
 * the nightly reset.
 */

/** The customers with a past, by their short names. The others are new. */
export const PAST_PEOPLE = [
  'jordan',
  'elena',
  'ines',
  'dana',
  'casey',
  'tomas',
  'kofi',
  'mara',
] as const
export type PastPerson = (typeof PAST_PEOPLE)[number]

/** One thing somebody did, with how it ended where it can end in two ways. */
export type PastAct =
  | {
      do: 'deposit'
      amount: bigint
      account: string
      ends: 'settled' | 'returned'
    }
  | { do: 'withdraw'; amount: bigint; account: string }
  /** ACUSD to the customer's own wallet, on their list. */
  | { do: 'send'; amount: bigint }
  /**
   * An order that filled: a market order, or one with a limit that every
   * price the market reaches meets. Or a limit order under any such price,
   * which ran out after a day or was cancelled before.
   */
  | {
      do: 'order'
      side: 'buy' | 'sell'
      symbol: InstrumentSymbol
      quantity: bigint
      ends: 'filled' | 'expired' | 'cancelled'
      limitPrice?: bigint
    }
  /** Dollars to ACUSD, or back. The amount is dollars. */
  | { do: 'mint' | 'burn'; usdAmount: bigint }

const deposit = (
  amount: bigint,
  account = CHECKING,
  ends: 'settled' | 'returned' = 'settled'
): PastAct => ({ do: 'deposit', amount, account, ends })
const withdraw = (amount: bigint, account = CHECKING): PastAct => ({
  do: 'withdraw',
  amount,
  account,
})
const order =
  (side: 'buy' | 'sell', ends: 'filled' | 'expired' | 'cancelled') =>
  (symbol: InstrumentSymbol, shares: bigint): PastAct => ({
    do: 'order',
    side,
    symbol,
    quantity: shares * 1_000_000n,
    ends,
  })
const buy = order('buy', 'filled')
const sell = order('sell', 'filled')
const send = (amount: bigint): PastAct => ({ do: 'send', amount })
const mint = (usdAmount: bigint): PastAct => ({ do: 'mint', usdAmount })
const burn = (usdAmount: bigint): PastAct => ({ do: 'burn', usdAmount })

/** Jordan's pay, every second Friday, and what it was after the raise. */
const PAY = 1_980_40n
const PAY_AFTER_RAISE = 2_061_85n
const RENT = 1_120_00n

/** The day the past begins on, in days before the Friday it ends on. */
export const PAST_DAYS = 91

/** Days before that Friday, the time in UTC, and what was done. */
type Entry = readonly [day: number, time: string, act: PastAct]

export const PAST: Readonly<Record<PastPerson, readonly Entry[]>> = {
  /**
   * Jordan Lee puts part of every pay here, pays rent and bills from it,
   * and buys a few shares when something is left. Twice there are dollars
   * turned into ACUSD, sent on to a wallet of Jordan's own, and what was
   * left of them turned back.
   */
  jordan: [
    [91, '15:24', deposit(1_200_00n)],
    [90, '17:41', buy('ACME', 2n)],
    [85, '19:12', buy('ORBT', 8n)],
    [84, '14:06', deposit(PAY)],
    [82, '18:33', withdraw(640_75n)],
    // A week with nothing
    [70, '14:11', deposit(PAY)],
    [69, '16:28', mint(500_00n)],
    [66, '20:05', send(180_250000n)],
    [65, '13:47', withdraw(186_42n)],
    [60, '13:52', withdraw(RENT)],
    // The bank sent this one back, so it came from the other account
    [58, '15:38', deposit(412_13n, CHECKING, 'returned')],
    [57, '12:49', deposit(412_00n, SAVINGS)],
    [56, '14:03', deposit(PAY)],
    // Another one
    [45, '18:20', buy('NOVA', 3n)],
    [42, '14:27', deposit(PAY)],
    [41, '17:02', withdraw(350_00n, SAVINGS)],
    [38, '19:44', buy('ACME', 4n)],
    [37, '13:31', withdraw(97_08n)],
    [33, '16:55', send(240_500000n)],
    [31, '15:16', order('buy', 'expired')('NOVA', 5n)],
    [30, '13:58', withdraw(RENT)],
    [28, '14:09', deposit(PAY_AFTER_RAISE)],
    // The largest: a trip
    [25, '18:47', withdraw(1_740_30n)],
    [24, '20:31', sell('ORBT', 5n)],
    [18, '15:22', burn(79_25n)],
    [17, '17:13', buy('NOVA', 6n)],
    [16, '14:45', withdraw(212_87n)],
    [14, '14:18', deposit(PAY_AFTER_RAISE)],
    [12, '19:37', mint(300_00n)],
    [11, '16:41', order('buy', 'cancelled')('ORBT', 10n)],
    [10, '18:08', send(120_750000n)],
    [9, '13:26', withdraw(350_00n, SAVINGS)],
    [4, '15:50', sell('ACME', 2n)],
    [3, '17:32', withdraw(468_55n)],
    [2, '19:21', burn(179_25n)],
    [1, '13:49', withdraw(RENT)],
    [0, '14:13', deposit(PAY_AFTER_RAISE)],
  ],
  /** Elena Ruiz saves, and tries a little of everything. */
  elena: [
    [86, '16:19', deposit(900_00n, SAVINGS)],
    [80, '19:26', buy('ORBT', 10n)],
    [64, '13:08', deposit(450_25n)],
    [59, '17:54', withdraw(220_60n)],
    [44, '18:41', mint(400_00n)],
    [39, '14:37', buy('NOVA', 4n)],
    [26, '16:12', deposit(675_40n)],
    [21, '12:56', withdraw(380_00n, SAVINGS)],
    [13, '20:17', sell('ORBT', 4n)],
    [8, '15:33', burn(150_00n)],
  ],
  /** Ines Moreau keeps money here and takes it out when it is needed. */
  ines: [
    [78, '14:52', deposit(1_350_00n)],
    [67, '18:09', withdraw(245_90n)],
    [53, '15:05', buy('ACME', 2n)],
    [36, '13:39', deposit(520_75n)],
    [20, '17:24', withdraw(610_30n, SAVINGS)],
    [7, '16:46', withdraw(85_45n)],
  ],
  /** Dana Ortiz's business has put its first money in. */
  dana: [[22, '15:02', deposit(DANA_DEPOSIT)]],
  /** Casey Wells keeps some ACUSD, which a stranger goes after. */
  casey: [
    [74, '15:41', deposit(1_500_00n)],
    [61, '17:23', mint(900_00n)],
    [47, '14:08', buy('ACME', 2n)],
    [32, '18:55', deposit(620_00n, SAVINGS)],
    [19, '16:03', withdraw(240_00n)],
  ],
  // What three others have in the last days, and what they do with it then
  tomas: [[8, '17:26', deposit(QUEUE_STORIES.tomas.deposit)]],
  kofi: [
    [15, '14:33', deposit(QUEUE_STORIES.kofi.deposit)],
    [11, '16:07', mint(QUEUE_STORIES.kofi.mint)],
  ],
  mara: [
    [29, '19:05', deposit(QUEUE_STORIES.mara.deposit)],
    [23, '13:19', mint(QUEUE_STORIES.mara.mint)],
  ],
}

/** A buy that fills whatever the price is, with a limit above all of them. */
const buyAtAnyPrice = ({
  symbol,
  quantity,
}: {
  symbol: InstrumentSymbol
  quantity: bigint
}): PastAct => ({
  do: 'order',
  side: 'buy',
  symbol,
  quantity,
  ends: 'filled',
  limitPrice: fillingLimit(symbol),
})

/**
 * What Jordan did on the last afternoon, by the hours and minutes after it
 * began (cast.ts has the amounts). All of it is over by the evening, when
 * the played part goes on.
 */
const LAST_AFTERNOON: readonly (readonly [string, PastAct])[] = [
  ['0:00', deposit(JORDAN_STORY.settledDeposits[0])],
  ['1:46', deposit(JORDAN_STORY.settledDeposits[1], SAVINGS)],
  ['2:08', buyAtAnyPrice(JORDAN_STORY.filledBuys[0])],
  ['2:11', buyAtAnyPrice(JORDAN_STORY.filledBuys[1])],
  ['2:31', mint(JORDAN_STORY.mint)],
  ['3:19', withdraw(JORDAN_STORY.settledWithdrawal, SAVINGS)],
]

/** An act with who did it and the moment they did. */
export interface DatedAct {
  who: PastPerson
  at: Date
  act: PastAct
}

/** Milliseconds of a time of day, or of a time after something. */
const msOf = (time: string) => {
  const [hours, minutes] = time.split(':').map(Number)
  return (hours * 60 + minutes) * 60_000
}

/** Nobody presses a button on the full minute. */
const secondsOf = (index: number) => 1000 * (1 + ((index * 23 + 10) % 59))

/** Every act of the past that ends on the Friday `lastDay`, the oldest first. */
export function pastActs(lastDay: Date): DatedAct[] {
  return PAST_PEOPLE.flatMap((who) =>
    PAST[who].map(([day, time, act], index): DatedAct => {
      const midnight = lastDay.getTime() - day * DAY_MS
      return {
        who,
        at: new Date(midnight + msOf(time) + secondsOf(index)),
        act,
      }
    })
  ).sort((a, b) => a.at.getTime() - b.at.getTime())
}

/** What Jordan did on the afternoon that began at `start`. */
export const lastAfternoonActs = (start: Date): DatedAct[] =>
  LAST_AFTERNOON.map(([time, act], index) => ({
    who: 'jordan',
    at: new Date(start.getTime() + msOf(time) + secondsOf(index)),
    act,
  }))
