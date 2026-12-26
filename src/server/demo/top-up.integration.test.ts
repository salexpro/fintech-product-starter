import { eq, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { PERSONAS, type PersonaKey } from '~domain/demo/personas'
import { withdrawalLocked } from '~domain/ledger/templates'
import type { UserProvisioner } from '~server/auth/adapter'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import { seedPersonas, seedReferenceData } from '~server/db/seed'
import { auditLog, authUser, ledgerJournals } from '~server/db/schema'
import { customerBalances } from '~server/ledger/balances'
import { health } from '~server/ledger/health'
import { post } from '~server/ledger/post'
import { ownedChangesAfter } from '~server/portfolio'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { topUpDemoCustomer, tryTopUp } from './top-up'

// On a real database, since what is under test is a lock, a journal and an
// audit row that commit together

let t: TestDb

const provision: UserProvisioner = async (tx, { id, email, name }) => {
  const [user] = await tx
    .insert(authUser)
    .values({ id, email, name, emailVerified: true })
    .returning()
  return { id, email, name, twoFactorEnabled: user.twoFactorEnabled }
}

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  await seedReferenceData(t.db)
  await seedPersonas(t.db, provision)
}, 120_000)
afterAll(() => t.close())
afterEach(() => vi.restoreAllMocks())

const persona = (key: PersonaKey) => PERSONAS.find((one) => one.key === key)!
const customerId = async (key: PersonaKey) =>
  (await customerOfUser(t.db, persona(key).id))!.id

/** What they can spend, by asset, in minor units. */
async function available(key: PersonaKey): Promise<Record<string, bigint>> {
  const balances = await customerBalances(t.db, await customerId(key))
  return Object.fromEntries(
    balances.map((balance) => [balance.asset.code, balance.available])
  )
}

/** Sets this much aside for a payment, so it cannot be spent. */
async function spend(key: PersonaKey, asset: 'USD' | 'ACUSD', amount: bigint) {
  const transferId = crypto.randomUUID()
  const lock = withdrawalLocked({
    transferId,
    customerId: await customerId(key),
    asset,
    amount,
  })
  await withTx(t.db, (tx) =>
    post(tx, { type: 'transfer', id: transferId }, lock)
  )
}

const topUps = () =>
  t.db
    .select()
    .from(ledgerJournals)
    .where(eq(ledgerJournals.kind, 'demo.topped_up'))

describe('filling up a customer of the demo', () => {
  it('starts one who has nothing, then leaves them alone while they have enough', async () => {
    expect(await available('jordan')).toEqual({})
    expect(await topUpDemoCustomer(t.db, persona('jordan'))).toBe(true)
    expect(await available('jordan')).toEqual({
      USD: 1_000_00n,
      ACUSD: 2_000_000000n,
    })
    expect(await topUpDemoCustomer(t.db, persona('jordan'))).toBe(false)
    expect(await topUps()).toHaveLength(1)
  })

  it('does it once when two visitors arrive at the same moment', async () => {
    await spend('jordan', 'ACUSD', 1_900_000000n)
    const before = (await topUps()).length
    const arrivals = await Promise.all(
      Array.from({ length: 8 }, () =>
        topUpDemoCustomer(t.db, persona('jordan'))
      )
    )
    expect(arrivals.filter(Boolean)).toHaveLength(1)
    expect(await topUps()).toHaveLength(before + 1)
    // Filled up to the mark, not past it. The dollars were not low
    expect(await available('jordan')).toEqual({
      USD: 1_000_00n,
      ACUSD: 2_000_000000n,
    })
  })

  it('is money that came in on their chart, and nothing the prices did', async () => {
    const { changes } = await ownedChangesAfter(
      t.db,
      await customerId('jordan'),
      { after: new Date(0), now: new Date() }
    )
    const since = changes.filter(({ amount }) => amount > 0n)
    expect(since).not.toEqual([])
    expect(since.every(({ isExternal }) => isExternal)).toBe(true)
  })

  it('says so in the audit log, as the system, in the same transaction', async () => {
    await spend('jordan', 'USD', 950_00n)
    await topUpDemoCustomer(t.db, persona('jordan'), 'request-of-the-sign-in')
    const [row] = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.requestId, 'request-of-the-sign-in'))
    expect(row).toMatchObject({
      actorType: 'system',
      action: 'ledger.journal.posted',
      entityType: 'ledger_journal',
      trigger: 'system',
      after: {
        kind: 'demo.topped_up',
        customerId: await customerId('jordan'),
        USD: '950.00',
      },
    })
    expect(row.after).not.toHaveProperty('ACUSD')
    const [journal] = await t.db
      .select()
      .from(ledgerJournals)
      .where(eq(ledgerJournals.id, row.entityId))
    expect(journal.reference).toBe(
      (row.after as { reference: string }).reference
    )
  })

  it('leaves the ledger in order: every dollar owed is at the bank, and every token is backed', async () => {
    await topUpDemoCustomer(t.db, persona('dana'))
    expect(await available('dana')).toEqual({ USD: 2_400_00n })
    expect(await health(t.db)).toMatchObject({ ok: true })
    const { rows } = await t.db.execute(sql`
      select sum(b.amount) filter (where a.code = 'plat:bank')::text as bank,
             sum(b.amount) filter (where a.code = 'plat:reserve' or (a.kind = 'customer' and b.asset = 'USD'))::text as owed,
             (sum(b.amount) filter (where a.code = 'plat:reserve') * 10000)::text as backing,
             sum(b.amount) filter (where a.code = 'plat:circulation')::text as tokens
        from ledger_balances b join ledger_accounts a on a.id = b.account_id`)
    const [{ bank, owed, backing, tokens }] = rows
    expect(bank).toBe(owed)
    expect(backing).toBe(tokens)
  })

  it('gives nothing to Sam, who shows a customer before the check, or to staff', async () => {
    for (const key of ['sam', 'riley', 'morgan', 'avery'] as const) {
      expect(await topUpDemoCustomer(t.db, persona(key)), key).toBe(false)
    }
  })

  it('never keeps a visitor out: a top-up that fails is logged, and that is all', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const broken = {
      select: () => {
        throw new Error('the database is away')
      },
    } as unknown as TestDb['db']
    await tryTopUp(broken, persona('jordan'), 'r1')
    expect(log).toHaveBeenCalledOnce()
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({
      event: 'demo.top_up.failed',
      persona: 'jordan',
      requestId: 'r1',
    })
  })
})
