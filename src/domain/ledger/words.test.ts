import { describe, expect, it } from 'vitest'

import { journalKindWords, ledgerAheadMessage } from './words'

describe('the ledger in words', () => {
  it('names the kinds of journals', () => {
    expect(journalKindWords('deposit.settled.reverted')).toBe(
      'Deposit settled, undone'
    )
    expect(journalKindWords('withdrawal.locked')).toBe('Withdrawal locked')
    expect(journalKindWords('trade.buy.filled')).toBe('Buy filled')
    expect(journalKindWords('trade.settled')).toBe('Trade settled')
    // Minting and burning are words of the chain, and not of who reads this
    expect(journalKindWords('conversion.mint.locked')).toBe(
      'Conversion to ACUSD locked'
    )
    expect(journalKindWords('conversion.burn.confirmed.reverted')).toBe(
      'Conversion to dollars confirmed, undone'
    )
  })

  it('says of an earlier decision what it did to the money, and which button makes it again', () => {
    expect(ledgerAheadMessage(['withdrawal.locked.reverted'])).toBe(
      'The customer has the money of this withdrawal back. An earlier decision did that, and was lost before it was saved. This one moved no money and saved nothing here. Wait a minute and load the page again. If it looks the same, choose Mark failed again, or Reject for a Travel Rule record. No money moves twice. In the ledger: Withdrawal locked, undone.'
    )
    expect(
      ledgerAheadMessage([
        'deposit.settled.reverted',
        'deposit.initiated.reverted',
      ])
    ).toMatch(
      /^The money of this deposit is out .+Mark returned or Mark failed/
    )
    expect(ledgerAheadMessage(['trade.buy.filled', 'trade.settled'])).toMatch(
      /^The ledger has a fill .+Buy filled; Trade settled\.$/
    )
    // Any other kind has words as well
    expect(ledgerAheadMessage(['conversion.mint.confirmed'])).toMatch(
      /^The ledger has moved money .+choose what was decided then\./
    )
  })
})
