import { eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import { customerAccountCode } from '~domain/ledger/accounts'
import { provisionUser } from '~server/auth/better-auth/provision'
import { customerOfUser } from '~server/customers/customers'
import { balanceOf, customerBalances } from '~server/ledger/balances'
import { health } from '~server/ledger/health'
import { createTestAuth } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import {
  fundPersona,
  PERSONA_FUND_USAGE,
  PersonaFundError,
  type FundPersonaInput,
} from './persona-fund'
import { ledgerJournals } from './schema'
import { seedPersonas } from './seed'

let t: TestDb
/** A database with the reference data and no personas. */
let empty: TestDb

beforeAll(async () => {
  t = await createTestDb()
  empty = await createTestDb()
  const testAuth = createTestAuth(t)
  await seedPersonas(t.db, (db, input) =>
    provisionUser(testAuth.auth, db, input)
  )
})

afterAll(async () => {
  await t.close()
  await empty.close()
})

const fund = (input: FundPersonaInput) =>
  fundPersona(t.db, input, { production: false })

const customerIdOf = async (key: string) => {
  const persona = PERSONAS.find((candidate) => candidate.key === key)!
  return (await customerOfUser(t.db, persona.id))!.id
}

const figuresOf = async (key: string, asset: string) => {
  const balances = await customerBalances(t.db, await customerIdOf(key))
  const held = balances.find((balance) => balance.asset.code === asset)
  return {
    available: held?.available ?? 0n,
    pending: held?.pending ?? 0n,
    locked: held?.locked ?? 0n,
  }
}

const journalCount = async () =>
  (
    await t.db
      .select({ id: ledgerJournals.id })
      .from(ledgerJournals)
      .where(like(ledgerJournals.reference, 'dev_fund_%'))
  ).length

const refusal = async (attempt: Promise<unknown>) => {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(PersonaFundError)
    return (error as PersonaFundError).message
  }
  throw new Error('Expected the request to be refused')
}

describe('fundPersona', () => {
  it('gives a persona settled dollars through the deposit templates', async () => {
    const before = await figuresOf('jordan', 'USD')

    const result = await fund({ key: 'jordan', amount: '250.00' })

    expect(result).toMatchObject({
      asset: 'USD',
      amount: 250_00n,
      journals: ['deposit.initiated', 'deposit.settled'],
    })
    expect(result.persona.name).toBe('Jordan Lee')
    expect(result.reference).toMatch(/^dev_fund_[0-9a-f-]{36}$/)
    expect(await figuresOf('jordan', 'USD')).toEqual({
      available: before.available + 250_00n,
      pending: before.pending,
      locked: before.locked,
    })

    const posted = await t.db
      .select({ kind: ledgerJournals.kind })
      .from(ledgerJournals)
      .where(eq(ledgerJournals.reference, result.reference))
    expect(posted.map((journal) => journal.kind).sort()).toEqual([
      'deposit.initiated',
      'deposit.settled',
    ])
  })

  it('adds again on every run, under a new reference each time', async () => {
    const before = await figuresOf('sam', 'USD')
    const first = await fund({ key: 'sam', amount: '10' })
    const second = await fund({ key: 'sam', amount: '10' })

    expect(second.reference).not.toBe(first.reference)
    expect((await figuresOf('sam', 'USD')).available).toBe(
      before.available + 20_00n
    )
  })

  it('gives ACUSD by converting deposited dollars, and leaves the dollars as they were', async () => {
    const usdBefore = await figuresOf('jordan', 'USD')
    const acusdBefore = await figuresOf('jordan', 'ACUSD')

    const result = await fund({ key: 'jordan', amount: '50', asset: 'acusd' })

    expect(result).toMatchObject({
      asset: 'ACUSD',
      // Six decimals: fifty tokens
      amount: 50_000_000n,
      journals: [
        'deposit.initiated',
        'deposit.settled',
        'conversion.mint.locked',
        'conversion.mint.reserved',
        'conversion.mint.submitted',
        'conversion.mint.confirmed',
      ],
    })
    expect(await figuresOf('jordan', 'ACUSD')).toEqual({
      available: acusdBefore.available + 50_000_000n,
      pending: acusdBefore.pending,
      locked: acusdBefore.locked,
    })
    expect(await figuresOf('jordan', 'USD')).toEqual(usdBefore)
  })

  it('keeps the ledger whole: balanced journals, and a reserve behind every token', async () => {
    await fund({ key: 'jordan', amount: '75.25' })
    await fund({ key: 'sam', amount: '12.34', asset: 'ACUSD' })

    expect(await health(t.db)).toMatchObject({
      ok: true,
      assetImbalances: [],
      unbalancedJournals: [],
      balanceMismatches: [],
    })
    // Nothing is in flight, so the dollars in reserve equal the tokens issued
    const reserved = await balanceOf(t.db, 'plat:reserve', 'USD', 'reserved')
    const issued = await balanceOf(
      t.db,
      'plat:circulation',
      'ACUSD',
      'circulation'
    )
    expect(issued).toBe(reserved * 10_000n)
  })

  it('reads the amount as text, exactly', async () => {
    const before = await figuresOf('jordan', 'USD')
    // Three tenths as two parts: the sum a float gets wrong
    await fund({ key: 'jordan', amount: '0.1' })
    await fund({ key: 'jordan', amount: '0.2' })
    // And an amount past what a float can count cent by cent
    await fund({ key: 'jordan', amount: '90071992547409930.01' })

    expect((await figuresOf('jordan', 'USD')).available).toBe(
      before.available + 30n + 90_071_992_547_409_930_01n
    )
  })

  it('takes the persona and the asset in any case', async () => {
    const result = await fund({ key: 'JORDAN', amount: '1', asset: 'usd' })
    expect(result).toMatchObject({ asset: 'USD', amount: 100n })
  })

  it.each([
    ['an exponent', '1e3'],
    ['digit grouping', '1,000'],
    ['a currency symbol', '$10'],
    ['a minus sign', '-5'],
    ['a plus sign', '+5'],
    ['spaces', ' 5'],
    ['words', 'ten'],
    ['nothing', ''],
    ['a leading zero', '010'],
  ])('refuses an amount with %s, and says what it wants', async (_, amount) => {
    const before = await journalCount()
    const message = await refusal(fund({ key: 'jordan', amount }))
    expect(message).toMatch(/is not an amount\. Use a plain decimal/)
    expect(await journalCount()).toBe(before)
  })

  it('refuses zero', async () => {
    for (const amount of ['0', '0.00']) {
      expect(await refusal(fund({ key: 'jordan', amount }))).toBe(
        'The amount has to be more than zero.'
      )
    }
  })

  it('refuses more decimals than the asset can be funded with', async () => {
    expect(await refusal(fund({ key: 'jordan', amount: '1.234' }))).toMatch(
      /more than two decimals\. Dollars have two\./
    )
    expect(
      await refusal(fund({ key: 'jordan', amount: '1.234567', asset: 'ACUSD' }))
    ).toMatch(/a conversion is priced in whole cents/)
  })

  it('refuses shares, and says what to do instead', async () => {
    const before = await journalCount()
    for (const asset of ['ACME', 'nova']) {
      const message = await refusal(fund({ key: 'jordan', amount: '1', asset }))
      expect(message).toMatch(/shares are not supported: a fill needs a price/)
      expect(message).toMatch(/Fund dollars and place an order instead/)
    }
    expect(await journalCount()).toBe(before)
  })

  it('refuses an asset it has never heard of', async () => {
    expect(
      await refusal(fund({ key: 'jordan', amount: '1', asset: 'EUR' }))
    ).toBe('"EUR" is not an asset this tool can fund. Use USD or ACUSD.')
  })

  it('refuses a persona it does not know', async () => {
    expect(await refusal(fund({ key: 'alex', amount: '1' }))).toBe(
      'There is no persona called "alex". The customers are jordan and sam.'
    )
  })

  it.each(['riley', 'morgan', 'avery'])(
    'refuses %s, who is staff and has no customer record',
    async (key) => {
      const before = await journalCount()
      const message = await refusal(fund({ key, amount: '100' }))
      expect(message).toMatch(
        /has no customer record: staff hold no balances\. The customers are jordan and sam\./
      )
      expect(await journalCount()).toBe(before)
    }
  )

  it('tells a customer persona that is not in the database to seed first', async () => {
    expect(
      await refusal(
        fundPersona(
          empty.db,
          { key: 'jordan', amount: '100' },
          { production: false }
        )
      )
    ).toBe(
      'Jordan Lee has no customer record in this database. Run pnpm db:seed first.'
    )
  })

  it('refuses to run in production, before it reads anything', async () => {
    const before = await journalCount()
    const usdBefore = await figuresOf('jordan', 'USD')
    // A database that fails the test if it is touched at all
    const untouchable = new Proxy(
      {},
      {
        get() {
          throw new Error('the database was touched')
        },
      }
    ) as typeof t.db

    for (const input of [
      { key: 'jordan', amount: '100' },
      // Whatever was typed, the refusal is the same
      { key: '', amount: '' },
      { key: 'riley', amount: 'ten', asset: 'ACME' },
    ]) {
      const message = await refusal(
        fundPersona(untouchable, input, { production: true })
      )
      expect(message).toMatch(/development tool/)
      expect(message).toMatch(/does not run in production/)
    }
    expect(await journalCount()).toBe(before)
    expect(await figuresOf('jordan', 'USD')).toEqual(usdBefore)
  })

  it('posts to the ledger account of the customer record', async () => {
    const customerId = await customerIdOf('sam')
    const before = await balanceOf(
      t.db,
      customerAccountCode(customerId),
      'USD',
      'available'
    )
    await fund({ key: 'sam', amount: '5.55' })
    expect(
      await balanceOf(t.db, customerAccountCode(customerId), 'USD', 'available')
    ).toBe(before + 5_55n)
  })
})

describe('the usage text', () => {
  it('names the customers, the assets, and what is left out and why', () => {
    expect(PERSONA_FUND_USAGE).toMatch(
      /^Usage: pnpm persona:fund <jordan\|sam> <amount> \[USD\|ACUSD\]/
    )
    expect(PERSONA_FUND_USAGE).toMatch(/Shares are not supported/)
    expect(PERSONA_FUND_USAGE).toMatch(/no transfer behind them/)
    expect(PERSONA_FUND_USAGE).toMatch(/For local use only/)
  })
})
