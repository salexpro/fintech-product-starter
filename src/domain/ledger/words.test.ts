import { describe, expect, it } from 'vitest'

import { journalKindWords, ledgerAheadMessage } from './words'

describe('the ledger in words', () => {
  it('names the kinds of journals', () => {
    expect(journalKindWords('deposit.settled.reverted')).toBe(
      'Deposit settled, undone'
    )
    expect(journalKindWords('withdrawal.locked')).toBe('Withdrawal locked')
  })

  it('says of an earlier decision what it did, and what to do now', () => {
    const message = ledgerAheadMessage(['trade.buy.filled', 'trade.settled'])
    expect(message).toContain('(Trade buy filled; Trade settled)')
    expect(message).toContain('make that earlier decision again')
  })
})
