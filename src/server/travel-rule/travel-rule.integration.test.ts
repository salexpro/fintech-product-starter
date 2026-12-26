import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { screeningEvent } from '~domain/compliance/screening'
import {
  transferClearedEvent,
  travelRuleDueEvent,
} from '~domain/transfers/events'
import { failureCodeOf } from '~domain/transfers/failure'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import type { AddressDetails } from '~domain/travel-rule/details'
import { TRAVEL_RULE_APPROVE_NOTES } from '~domain/travel-rule/ops-gate'
import { getAuthAdapter } from '~server/auth'
import { seedApprovedBusiness } from '~server/business/seed'
import { overrideScreening } from '~server/compliance/screening'
import { setRoles } from '~server/authz/roles'
import { withTx, type Tx } from '~server/db/client'
import {
  auditLog,
  authUser,
  customers,
  idempotencyRecords,
  ledgerJournals,
  mockProviderRecords,
  outboxEvents,
  screeningHolds,
  stateTransitions,
  transfers,
  travelRuleParties,
  travelRuleRecords,
  withdrawalDestinations,
} from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { setRouteRuntime } from '~server/http/runtime'
import { customerBalances, health } from '~server/ledger'
import { append } from '~server/outbox/append'
import { createHandlerRegistry } from '~server/outbox/handlers'
import { requeueDead } from '~server/outbox/requeue'
import { custodyProvider, type CustodyPort } from '~server/providers/custody'
import { createMockCustody } from '~server/providers/custody/mock'
import { screeningProvider } from '~server/providers/screening'
import {
  travelRuleProvider,
  type SendExchangeInput,
  type TravelRulePort,
} from '~server/providers/travelRule'
import {
  createMockTravelRule,
  MOCK_COUNTERPARTIES,
} from '~server/providers/travelRule/mock'
import { createWithdrawal } from '~server/transfers/create'
import {
  addDestination,
  removeDestination,
} from '~server/transfers/destinations'
import { registerTransferHandlers } from '~server/transfers/handlers'
import {
  lockTransfer,
  unparkTransfer,
  type Transfer,
} from '~server/transfers/moves'
import { transferTimeline, transferView } from '~server/transfers/read'
import { stuckTransfers } from '~server/transfers/sweepers'
import { timelineOf } from '~server/transitions/record'
import { runBackgroundWork } from '~server/work/run'
import { pgError } from '~test/setup/pg-error'
import { createTestCustomer, fundTestAcusd } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { OWN_WALLET } from '~test/setup/test-transfer'

import { decideTravelRuleRequest, type TravelRuleDecision } from './ops'
import { purgeTravelRuleNames } from './purge'

// Sends to an address, from the request to the custodian or back,
// through the real outbox and sweepers. Both vendors are the mocks with
// every call counted, so a test can say what left the app and when.

let t: TestDb
let clock = new Date('2026-03-01T10:00:00.000Z')

/**
 * Every call that left the app, in order, with the send it was about.
 * The file shares one database, so the sends of other tests go on too.
 */
let calls: { call: string; about: string }[] = []
let messages: SendExchangeInput[] = []
/** The send each exchange is about, by the vendor's reference. */
const exchanges = new Map<string, string>()
const transferOf = (key: string) => key.split(':')[1]

/** The mock vendors, counted, with some calls replaced. */
function watch(
  replaced: Partial<TravelRulePort> = {},
  custody: Partial<CustodyPort> = {}
) {
  const vendor = { ...createMockTravelRule(), ...replaced }
  travelRuleProvider.override({
    counterparties: () => vendor.counterparties(),
    assessAddress(input) {
      calls.push({ call: 'assess', about: transferOf(input.key) })
      return vendor.assessAddress(input)
    },
    async send(input) {
      calls.push({ call: 'send', about: transferOf(input.key) })
      messages.push(input)
      const answer = await vendor.send(input)
      exchanges.set(answer.reference, transferOf(input.key))
      return answer
    },
    getExchange(reference, now) {
      calls.push({ call: 'ask', about: exchanges.get(reference) ?? '' })
      return vendor.getExchange(reference, now)
    },
  })
  const custodian = { ...createMockCustody(), ...custody }
  custodyProvider.override({
    send(input) {
      calls.push({ call: 'custody', about: input.transferId })
      return custodian.send(input)
    },
    getSend: (reference, now) => custodian.getSend(reference, now),
  })
}
const callsOf = (id: string) =>
  calls.filter(({ about }) => about === id).map(({ call }) => call)
const count = (call: string, id: string) =>
  callsOf(id).filter((made) => made === call).length

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => clock })
  for (const id of ['staff_one', 'staff_two']) {
    await t.db.insert(authUser).values({
      id,
      name: id,
      email: `${id}@example.org`,
      emailVerified: true,
    })
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: id, roles: ['ops_reviewer'], grantedBy: 'test' })
    )
  }
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})
beforeEach(() => {
  calls = []
  messages = []
  overrideScreening(undefined)
  screeningProvider.override(undefined)
  watch()
})
afterEach(async () => {
  vi.restoreAllMocks()
  travelRuleProvider.override(undefined)
  custodyProvider.override(undefined)
  expect(await health(t.db)).toMatchObject({ ok: true })
})

const advance = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000)
}
const ids = Object.fromEntries(
  MOCK_COUNTERPARTIES.map((row) => [row.outcome, row.id])
) as Record<'accepted' | 'not_matched' | 'no_answer' | 'down', string>

const atProvider = (providerId: string | null): AddressDetails => ({
  ...OWN_WALLET,
  heldBy: 'provider',
  providerId,
})

/** One run of background work. `maxAttempts` makes the outbox give up sooner. */
const work = (maxAttempts?: number) =>
  runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
    ...(maxAttempts
      ? {
          handlers: registerTransferHandlers(createHandlerRegistry(), {
            maxAttempts,
          }),
        }
      : {}),
  })

/** Makes every wait of a send due now. */
async function makeDue(transferId: string) {
  await t.db
    .update(travelRuleRecords)
    .set({ nextAttemptAt: clock })
    .where(
      and(
        eq(travelRuleRecords.transferId, transferId),
        isNotNull(travelRuleRecords.nextAttemptAt)
      )
    )
  await t.db
    .update(transfers)
    .set({ nextAttemptAt: clock })
    .where(
      and(eq(transfers.id, transferId), isNotNull(transfers.nextAttemptAt))
    )
  await t.db
    .update(outboxEvents)
    .set({ nextAttemptAt: sql`now()` })
    .where(
      and(
        eq(outboxEvents.aggregateId, transferId),
        eq(outboxEvents.status, 'pending')
      )
    )
}

/** Moves the clock, makes the send's waits due and runs the work twice. */
async function round(transferId: string, seconds = 30) {
  advance(seconds)
  await makeDue(transferId)
  await work()
  await work()
}

const rowOf = async (id: string): Promise<Transfer> =>
  (await t.db.select().from(transfers).where(eq(transfers.id, id)))[0]
const recordOf = async (id: string) =>
  (
    await t.db
      .select()
      .from(travelRuleRecords)
      .where(eq(travelRuleRecords.transferId, id))
  )[0]
const partiesOf = async (id: string) =>
  (
    await t.db
      .select()
      .from(travelRuleParties)
      .where(eq(travelRuleParties.transferId, id))
  )[0]
const journalsOf = async (id: string) =>
  (
    await t.db
      .select({ kind: ledgerJournals.kind })
      .from(ledgerJournals)
      .where(eq(ledgerJournals.reference, id))
  )
    .map((row) => row.kind)
    .sort()
const exchangesKept = () =>
  t.db
    .select()
    .from(mockProviderRecords)
    .where(eq(mockProviderRecords.kind, 'travelRule'))

async function acusdOf(customerId: string) {
  const acusd = (await customerBalances(t.db, customerId)).find(
    (balance) => balance.asset.code === 'ACUSD'
  )
  return { available: acusd?.available ?? 0n, locked: acusd?.locked ?? 0n }
}

let made = 0
interface Sent {
  id: string
  customer: { id: string; userId: string }
  destinationId: string
}
const FUNDS = 5_000_000000n
const AMOUNT = 25_000000n

/** A customer with money, an address with these details, and a send to it. */
async function send(
  details: AddressDetails,
  options: {
    amount?: bigint
    ending?: string
    customer?: Sent['customer']
  } = {}
): Promise<Sent> {
  const customer = options.customer ?? (await createTestCustomer(t))
  await fundTestAcusd(t, customer.id, 5_000_00n)
  made += 1
  const address = `0x${made.toString(16).padStart(38, '7')}${options.ending ?? '11'}`
  const actor = { type: 'user', id: customer.userId } as const
  return withTx(t.db, async (tx) => {
    const destination = await addDestination(tx, {
      customerId: customer.id,
      label: 'A place',
      address,
      details,
      actor,
      now: clock,
      coolOffHours: 0,
    })
    const { transfer } = await createWithdrawal(tx, {
      customerId: customer.id,
      amount: options.amount ?? AMOUNT,
      destinationId: destination.id,
      actor,
      now: clock,
    })
    return { id: transfer.id, customer, destinationId: destination.id }
  })
}

const removeIn = (tx: Tx, { customer, destinationId }: Sent) =>
  removeDestination(tx, {
    customerId: customer.id,
    destinationId,
    actor: { type: 'user', id: customer.userId },
    now: clock,
  })
const remove = (sent: Sent) => withTx(t.db, (tx) => removeIn(tx, sent))

const decideIn = async (
  tx: Tx,
  id: string,
  decision: TravelRuleDecision,
  version: number,
  staff = 'staff_one'
) =>
  (
    await decideTravelRuleRequest(tx, {
      transferId: id,
      decision,
      expectedVersion: version,
      viewer: { id: staff, permissions: [] },
      auth: getAuthAdapter(),
      now: clock,
      requestId: 'test',
    })
  ).body

async function decide(
  id: string,
  decision: TravelRuleDecision,
  options: { staff?: string; version?: number } = {}
) {
  const version = options.version ?? (await recordOf(id)).version
  return withTx(t.db, (tx) =>
    decideIn(tx, id, decision, version, options.staff)
  )
}

const resume = (id: string) =>
  withTx(t.db, async (tx) =>
    unparkTransfer(tx, (await lockTransfer(tx, id))!, {
      to: 'submitting',
      actor: { type: 'operator', id: 'staff_one' },
      now: clock,
    })
  )

/** Rows as text, amounts included. */
const plain = (rows: unknown) =>
  JSON.stringify(rows, (_, value) =>
    typeof value === 'bigint' ? value.toString() : value
  )

/** The lock of a send that ended without going out: posted and undone once. */
const LOCK_UNDONE = ['withdrawal.locked', 'withdrawal.locked.reverted']

describe('a send to a provider', () => {
  it('does not call custody before the record is satisfied', async () => {
    const { id, customer } = await send(atProvider(ids.accepted))
    await work()
    expect((await rowOf(id)).state).toBe('exchanging')
    expect(await recordOf(id)).toMatchObject({ state: 'sent' })
    // However often work runs before the provider has answered
    for (let run = 0; run < 3; run += 1) {
      await makeDue(id)
      await work()
    }
    expect(count('send', id)).toBe(1)
    expect(count('custody', id)).toBe(0)
    expect((await acusdOf(customer.id)).locked).toBe(AMOUNT)

    await round(id)
    expect(await recordOf(id)).toMatchObject({
      state: 'satisfied',
      method: 'exchanged',
      nextAttemptAt: null,
    })
    expect(count('custody', id)).toBe(1)
    await round(id)
    expect((await rowOf(id)).state).toBe('settled')
    expect(callsOf(id).indexOf('custody')).toBeGreaterThan(
      callsOf(id).lastIndexOf('ask')
    )
  })

  it('tells the provider who sends and who receives, with the send', async () => {
    const { id, customer } = await send({
      ...atProvider(ids.accepted),
      recipient: 'other',
      recipientName: 'Nadia Ferro',
    })
    await work()
    const { key, message } = messages.find(({ key }) => transferOf(key) === id)!
    expect(key).toBe(`travel-rule:${id}`)
    const text = JSON.stringify(message.ivms101)
    expect(text).toContain('Tessa Vale')
    expect(text).toContain('Nadia Ferro')
    expect(text).toContain(customer.id)
    expect(message.transfer).toMatchObject({ asset: 'ACUSD', amount: AMOUNT })
  })

  it('names a business by its approved legal name, as a legal person', async () => {
    const customer = await createTestCustomer(t, { verified: false })
    await withTx(t.db, (tx) =>
      seedApprovedBusiness(tx, {
        customer,
        applicantName: 'Tessa Vale',
        at: clock,
      })
    )
    const { id } = await send(atProvider(ids.accepted), { customer })
    await work()
    const { originator, beneficiary } = messages.find(
      ({ key }) => transferOf(key) === id
    )!.message.ivms101
    for (const [person] of [
      originator.originatorPerson,
      beneficiary.beneficiaryPerson,
    ]) {
      expect(JSON.stringify(person)).toContain('legalPerson')
      expect(JSON.stringify(person)).toContain('Example Bakery')
      expect(JSON.stringify(person)).not.toContain('Tessa')
    }
    expect((await recordOf(id)).state).toBe('sent')
  })

  it('gives the money back once when declined, and tells the customer to check the recipient', async () => {
    const { id, customer } = await send(atProvider(ids.not_matched))
    await work()
    await round(id)
    const failed = await rowOf(id)
    expect(failed).toMatchObject({
      state: 'failed',
      failureReason: TRANSFER_REASONS.recipient_not_confirmed,
    })
    expect(failureCodeOf(failed)).toBe('RECIPIENT_NOT_CONFIRMED')
    expect(await recordOf(id)).toMatchObject({
      state: 'declined',
      declineReason: 'RECIPIENT_NOT_MATCHED',
    })
    // The same event once more, as a second delivery
    await append(t.db, travelRuleDueEvent(id, 99))
    await round(id)
    expect(await journalsOf(id)).toEqual(LOCK_UNDONE)
    expect(await acusdOf(customer.id)).toEqual({ available: FUNDS, locked: 0n })
    expect(count('custody', id)).toBe(0)
  })

  it('says no more than that it did not happen when the provider gives another reason, and keeps none of its words', async () => {
    watch({
      getExchange: async () => ({
        status: 'declined',
        reason: 'We know Tessa Vale and want nothing from there',
      }),
    })
    const { id } = await send(atProvider(ids.accepted))
    await work()
    await round(id)
    expect(failureCodeOf(await rowOf(id))).toBe('NOT_COMPLETED')
    expect((await recordOf(id)).declineReason).toBe('PROVIDER_DECLINED')
  })
})

describe('screening goes first', () => {
  const hold = () =>
    overrideScreening(async () => ({
      outcome: 'hold',
      holdId: 'hold_1',
      reason: 'SCREENING_TEST_HOLD',
    }))
  const decideHold = (id: string, resolution: 'released' | 'rejected') =>
    append(
      t.db,
      screeningEvent({
        subject: { type: 'transfer', id },
        holdId: 'hold_1',
        resolution,
      })
    )

  it('sends no data while screening holds the transfer', async () => {
    hold()
    const { id } = await send(atProvider(ids.accepted))
    await work()
    await work()
    expect((await rowOf(id)).state).toBe('held')
    expect(callsOf(id)).toEqual([])
    await decideHold(id, 'released')
    await work()
    expect((await rowOf(id)).state).toBe('exchanging')
    expect(callsOf(id)).toEqual(['assess', 'send'])
  })

  it('never sends any for a transfer that is rejected, and cancels its record', async () => {
    hold()
    const { id } = await send(atProvider(ids.accepted))
    await work()
    await decideHold(id, 'rejected')
    await work()
    expect((await rowOf(id)).state).toBe('rejected')
    expect((await recordOf(id)).state).toBe('cancelled')
    expect(callsOf(id)).toEqual([])
    expect(await journalsOf(id)).toEqual(LOCK_UNDONE)
  })

  it('is given the name of another person who receives, and never keeps it', async () => {
    const seen: (string | undefined)[] = []
    screeningProvider.override({
      async screen(request) {
        seen.push(request.recipientName)
        if (request.recipientName === undefined) {
          return { outcome: 'clear', reference: 'scr_2' }
        }
        return {
          outcome: 'review',
          reason: 'SCREENING_PROVIDER_REVIEW',
          reference: 'scr_1',
          details: { listedAs: 'nadia ferro', hits: [{ list: 'Ferro, N.' }] },
        }
      },
    })
    const { id } = await send({
      ...OWN_WALLET,
      recipient: 'other',
      recipientName: 'Nadia Ferro',
    })
    await work()
    expect(seen).toEqual(['Nadia Ferro'])
    const [held] = await t.db
      .select()
      .from(screeningHolds)
      .where(eq(screeningHolds.subjectId, id))
    expect(JSON.stringify(held.details)).toContain('[name]')
    expect(plain(held)).not.toMatch(/nadia|ferro/i)

    // The customer's own name is not sent with a send to themselves
    await send(OWN_WALLET)
    await work()
    expect(seen).toEqual(['Nadia Ferro', undefined])
  })
})

describe('no way around the record', () => {
  /** A send as the app left it before it kept records. */
  async function beforeMigration(sent: Sent, state: 'created' | 'submitting') {
    await t.db
      .delete(travelRuleParties)
      .where(eq(travelRuleParties.transferId, sent.id))
    await t.db
      .delete(travelRuleRecords)
      .where(eq(travelRuleRecords.transferId, sent.id))
    if (state === 'created') return
    await t.db
      .update(outboxEvents)
      .set({ status: 'done', processedAt: sql`now()` })
      .where(eq(outboxEvents.aggregateId, sent.id))
    await t.db.update(transfers).set({ state }).where(eq(transfers.id, sent.id))
    await append(t.db, transferClearedEvent(sent.id))
  }

  it('a payout resumed from parked cannot skip the exchange', async () => {
    const sent = await send(atProvider(ids.accepted))
    await beforeMigration(sent, 'submitting')
    await work()
    for (let round = 0; round < 2; round += 1) {
      expect(await rowOf(sent.id)).toMatchObject({
        state: 'parked',
        parkedFrom: 'submitting',
        failureReason: TRANSFER_REASONS.travel_rule_not_satisfied,
      })
      await resume(sent.id)
      await work()
    }
    expect(count('custody', sent.id)).toBe(0)
    expect((await acusdOf(sent.customer.id)).locked).toBe(AMOUNT)
  })

  it.each(['recorded', 'sent', 'in_review', 'cancelled'] as const)(
    'parks a payout whose record is %s, and says the custodian never had it',
    async (state) => {
      const sent = await send(atProvider(ids.accepted))
      await t.db
        .update(outboxEvents)
        .set({ status: 'done', processedAt: sql`now()` })
        .where(eq(outboxEvents.aggregateId, sent.id))
      await t.db
        .update(transfers)
        .set({ state: 'submitting' })
        .where(eq(transfers.id, sent.id))
      await t.db
        .update(travelRuleRecords)
        .set({
          state,
          ...(state === 'sent' && {
            providerReference: 'r',
            nextAttemptAt: new Date(clock.getTime() + 86_400_000),
            answerDueAt: clock,
          }),
          ...(state === 'in_review' && {
            reviewReason: 'NO_ANSWER' as const,
            reviewAt: clock,
          }),
        })
        .where(eq(travelRuleRecords.transferId, sent.id))
      await append(t.db, transferClearedEvent(sent.id))
      await work()
      expect((await rowOf(sent.id)).failureReason).toBe(
        TRANSFER_REASONS.travel_rule_not_satisfied
      )
      expect(
        (await timelineOf(t.db, 'transfer', sent.id)).at(-1)?.detail
      ).toEqual({ providerMayHave: false })
      expect(count('custody', sent.id)).toBe(0)
    }
  )

  it('holds for a payout event that died and was requeued', async () => {
    const sent = await send(atProvider(ids.accepted))
    await beforeMigration(sent, 'submitting')
    const [event] = await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: 5 })
      .where(
        and(
          eq(outboxEvents.aggregateId, sent.id),
          eq(outboxEvents.status, 'pending')
        )
      )
      .returning()
    await requeueDead(t.db, {
      eventId: event.eventId,
      actor: { type: 'operator', id: 'staff_one' },
    })
    await work()
    expect((await rowOf(sent.id)).state).toBe('parked')
    // It may have run before it died, so a person asks the custodian
    expect(
      (await timelineOf(t.db, 'transfer', sent.id)).at(-1)?.detail
    ).toEqual({ providerMayHave: true })
    expect(count('custody', sent.id)).toBe(0)
  })

  it('stops a send from before the records, and gives the money back', async () => {
    const sent = await send(OWN_WALLET)
    await beforeMigration(sent, 'created')
    await work()
    expect(await rowOf(sent.id)).toMatchObject({
      state: 'failed',
      failureReason: TRANSFER_REASONS.travel_rule_missing,
    })
    expect(await journalsOf(sent.id)).toEqual(LOCK_UNDONE)
    expect(callsOf(sent.id)).toEqual([])
  })

  it('refuses an address from before the app asked who holds it, with a code of its own', async () => {
    const sent = await send(OWN_WALLET)
    await t.db
      .update(withdrawalDestinations)
      .set({ heldBy: null, recipient: null })
      .where(eq(withdrawalDestinations.id, sent.destinationId))
    await expect(
      withTx(t.db, (tx) =>
        createWithdrawal(tx, {
          customerId: sent.customer.id,
          amount: AMOUNT,
          destinationId: sent.destinationId,
          actor: { type: 'user', id: sent.customer.userId },
          now: clock,
        })
      )
    ).rejects.toMatchObject({ status: 409, code: 'DESTINATION_DETAILS_NEEDED' })
  })

  it('moves a send once however many workers run at once', async () => {
    const { id } = await send(atProvider(ids.accepted))
    await Promise.all([work(), work(), work(), work()])
    advance(30)
    await makeDue(id)
    await Promise.all([work(), work(), work(), work()])
    await Promise.all([work(), work(), work(), work()])
    expect((await recordOf(id)).state).toBe('satisfied')
    expect(count('send', id)).toBe(1)
    expect(count('custody', id)).toBe(1)
  })
})

describe('when the exchange does not work', () => {
  it('goes to review on the last failed try, with the money locked', async () => {
    const { id, customer } = await send(atProvider(ids.down))
    await work(2)
    // The first try failed and the outbox tries again
    expect(await recordOf(id)).toMatchObject({ state: 'recorded' })
    await makeDue(id)
    await work(2)
    expect(await recordOf(id)).toMatchObject({
      state: 'in_review',
      reviewReason: 'EXCHANGE_UNAVAILABLE',
      reviewAt: clock,
    })
    expect((await rowOf(id)).state).toBe('exchanging')
    expect((await acusdOf(customer.id)).locked).toBe(AMOUNT)
    expect(count('custody', id)).toBe(0)
    // It waits for a person, and is not stuck behind a dead event
    const dead = await t.db
      .select()
      .from(outboxEvents)
      .where(
        and(eq(outboxEvents.aggregateId, id), eq(outboxEvents.status, 'dead'))
      )
    expect(dead).toEqual([])
  })

  it('sends one message across retries and ask again', async () => {
    const mock = createMockTravelRule()
    let lost = 2
    watch({
      async send(input) {
        const answer = await mock.send(input)
        // Taken, and the answer got lost on the way
        if (lost-- > 0) throw new Error('socket hang up')
        return answer
      },
    })
    const before = (await exchangesKept()).length
    const { id } = await send(atProvider(ids.no_answer))
    await work()
    await makeDue(id)
    await work()
    await makeDue(id)
    await work()
    expect(await recordOf(id)).toMatchObject({ state: 'sent' })
    expect(messages.every(({ key }) => key === `travel-rule:${id}`)).toBe(true)

    // A day with no answer, then a person asks again
    await round(id, 25 * 3600)
    expect(await recordOf(id)).toMatchObject({
      state: 'in_review',
      reviewReason: 'NO_ANSWER',
    })
    const sends = count('send', id)
    const asked = count('ask', id)
    await decide(id, { action: 'ask_again' })
    expect(await recordOf(id)).toMatchObject({
      state: 'sent',
      reviewReason: null,
    })
    await work()
    expect(count('ask', id)).toBeGreaterThan(asked)
    expect(count('send', id)).toBe(sends)
    expect((await exchangesKept()).length).toBe(before + 1)
    // It can wait out its time and be asked about once more
    await round(id, 25 * 3600)
    expect((await recordOf(id)).state).toBe('in_review')
    await decide(id, { action: 'ask_again' })
    expect((await recordOf(id)).state).toBe('sent')
  })

  it('asks a person when the vendor refuses for good, or answers with nothing it knows', async () => {
    watch({
      getExchange: async () => ({ status: 'lost' }) as never,
    })
    const { id } = await send(atProvider(ids.accepted))
    await work()
    await round(id)
    expect((await recordOf(id)).reviewReason).toBe('EXCHANGE_FAILED')
    expect(count('custody', id)).toBe(0)
  })

  it('sends nothing about a customer who cannot be paid, and goes on once they can', async () => {
    const sent = await send(atProvider(ids.accepted))
    const status = (value: 'active' | 'restricted') =>
      t.db
        .update(customers)
        .set({ status: value })
        .where(eq(customers.id, sent.customer.id))
    await status('restricted')
    await work()
    expect((await recordOf(sent.id)).reviewReason).toBe('CUSTOMER_NOT_PAYABLE')
    expect(callsOf(sent.id)).toEqual([])
    await status('active')
    await decide(sent.id, { action: 'ask_again' })
    await work()
    expect((await recordOf(sent.id)).state).toBe('sent')

    // Restricted again before the answer: the send stops at the payout
    await status('restricted')
    await round(sent.id)
    expect(await rowOf(sent.id)).toMatchObject({
      state: 'parked',
      failureReason: TRANSFER_REASONS.customer_not_payable,
    })
    expect(count('custody', sent.id)).toBe(0)
  })

  it('does not send for a customer with no name', async () => {
    const customer = await createTestCustomer(t)
    await t.db.delete(authUser).where(eq(authUser.id, customer.userId))
    const { id } = await send(atProvider(ids.accepted), { customer })
    await work()
    expect((await recordOf(id)).reviewReason).toBe('ORIGINATOR_NAME_MISSING')
    expect(callsOf(id)).toEqual([])

    // No note is true of it, so nobody can wave it through
    for (const note of TRAVEL_RULE_APPROVE_NOTES) {
      await expect(
        decide(id, { action: 'approve', note })
      ).rejects.toMatchObject({
        status: 409,
        code: 'TRAVEL_RULE_CANNOT_APPROVE',
      })
    }
    await work()
    expect(count('custody', id)).toBe(0)
    await decide(id, { action: 'reject', note: 'DETAILS_NOT_CONFIRMED' })
    expect(await journalsOf(id)).toEqual(LOCK_UNDONE)
  })

  it('cannot be approved for a customer who could not be paid, also once they can', async () => {
    const sent = await send(OWN_WALLET, { amount: 1_000_000000n, ending: 'e1' })
    const status = (value: 'active' | 'restricted') =>
      t.db
        .update(customers)
        .set({ status: value })
        .where(eq(customers.id, sent.customer.id))
    await status('restricted')
    await work()
    await status('active')
    for (const note of TRAVEL_RULE_APPROVE_NOTES) {
      await expect(
        decide(sent.id, { action: 'approve', note })
      ).rejects.toMatchObject({ code: 'TRAVEL_RULE_CANNOT_APPROVE' })
    }
    await work()
    expect(callsOf(sent.id)).toEqual([])
    // Asked again, the address turns out to be someone else's
    await decide(sent.id, { action: 'ask_again' })
    await work()
    expect((await recordOf(sent.id)).reviewReason).toBe('HOLDER_MISMATCH')
    expect(count('custody', sent.id)).toBe(0)
  })

  it('keeps what was found of the address when a later call of the step fails', async () => {
    watch({
      counterparties: async () => {
        throw new Error('socket hang up')
      },
    })
    const sent = await send(atProvider(null), { ending: 'e1' })
    await work(1)
    expect(await recordOf(sent.id)).toMatchObject({
      reviewReason: 'EXCHANGE_UNAVAILABLE',
      assessedHolderId: ids.accepted,
      controlShown: expect.any(Boolean),
    })
    // The address is not where the customer said, and no rule has judged it
    await expect(
      decide(sent.id, { action: 'approve', note: 'DATA_SENT_ANOTHER_WAY' })
    ).rejects.toMatchObject({ code: 'TRAVEL_RULE_CANNOT_APPROVE' })
  })

  it('gives the calls of one step the time of one between them', async () => {
    const mock = createMockTravelRule()
    const pause = () => new Promise((done) => setTimeout(done, 2_000))
    watch({
      async assessAddress(input) {
        await pause()
        return mock.assessAddress(input)
      },
      async counterparties() {
        await pause()
        return mock.counterparties()
      },
      async send(input) {
        await pause()
        return mock.send(input)
      },
    })
    // The form asks for the list too, with a deadline of its own
    const { id } = await send(atProvider(ids.accepted))
    await work(1)
    expect(await recordOf(id)).toMatchObject({
      state: 'in_review',
      reviewReason: 'EXCHANGE_UNAVAILABLE',
    })
  }, 30_000)
})

describe('a self-hosted wallet', () => {
  it('goes on below the threshold, and needs control from it on', async () => {
    const small = await send(OWN_WALLET, { amount: 999_999999n, ending: '00' })
    const large = await send(OWN_WALLET, {
      amount: 1_000_000000n,
      ending: '00',
    })
    const shown = await send(OWN_WALLET, { amount: 1_000_000000n })
    await work()
    expect(await recordOf(small.id)).toMatchObject({ method: 'hold_only' })
    expect(await recordOf(large.id)).toMatchObject({
      state: 'in_review',
      reviewReason: 'CONTROL_NOT_SHOWN',
      controlShown: false,
      // The values in force are kept with the record
      exchangeFrom: 0n,
      controlFrom: 1_000_000000n,
    })
    expect(await recordOf(shown.id)).toMatchObject({ method: 'control_shown' })
    expect(callsOf(small.id)).toEqual(['assess', 'custody'])
    expect(callsOf(large.id)).toEqual(['assess'])
    expect(callsOf(shown.id)).toEqual(['assess', 'custody'])
  })

  it('is reviewed when the address belongs to a provider after all', async () => {
    const { id } = await send(OWN_WALLET, { ending: 'e1' })
    await work()
    expect(await recordOf(id)).toMatchObject({
      reviewReason: 'HOLDER_MISMATCH',
      assessedHolderName: 'Harbor Demo Exchange',
    })
  })
})

describe('a removed address', () => {
  it('cancels the record when the address is removed, while the provider is asked and while a person looks', async () => {
    const asked = await send(atProvider(ids.no_answer))
    const reviewed = await send(atProvider(null))
    await work()
    expect((await recordOf(asked.id)).state).toBe('sent')
    expect((await recordOf(reviewed.id)).state).toBe('in_review')
    for (const sent of [asked, reviewed]) {
      await remove(sent)
      await work()
      expect(await rowOf(sent.id)).toMatchObject({
        state: 'failed',
        failureReason: TRANSFER_REASONS.destination_removed,
      })
      expect((await recordOf(sent.id)).state).toBe('cancelled')
      expect(await journalsOf(sent.id)).toEqual(LOCK_UNDONE)
      expect(count('custody', sent.id)).toBe(0)
    }
  })

  it('sends nothing when it was removed before the first step', async () => {
    const sent = await send(atProvider(ids.accepted))
    await remove(sent)
    await work()
    expect((await rowOf(sent.id)).state).toBe('failed')
    expect(callsOf(sent.id)).toEqual([])
  })

  /** Runs `act` in a transaction that stays open until `finish`. */
  async function held(act: (tx: Tx) => Promise<unknown>) {
    const acted = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const done = withTx(t.db, async (tx) => {
      await act(tx)
      acted.resolve()
      await finish.promise
    })
    await Promise.race([acted.promise, done])
    return {
      finish: () => {
        finish.resolve()
        return done
      },
    }
  }

  /** Waits until a session of this database waits for a lock. */
  const someoneWaits = () =>
    vi.waitFor(
      async () => {
        const { rows } = await t.db.execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
        )
        expect(rows.length).toBeGreaterThan(0)
      },
      { timeout: 5_000, interval: 20 }
    )

  const APPROVE = { action: 'approve', note: 'DATA_SENT_ANOTHER_WAY' } as const

  it('stops a send a person approves at the same moment, whichever comes first', async () => {
    // The removal is not committed yet when the approval asks
    const first = await send(atProvider(null))
    const second = await send(atProvider(null))
    await work()
    const removal = await held((tx) => removeIn(tx, first))
    const approval = decide(first.id, APPROVE)
    await someoneWaits()
    await removal.finish()
    await approval
    expect((await rowOf(first.id)).state).toBe('failed')

    // The approval is not committed yet when the customer removes it
    const approving = await held((tx) => decideIn(tx, second.id, APPROVE, 2))
    const removing = remove(second)
    await someoneWaits()
    await approving.finish()
    await removing
    expect((await rowOf(second.id)).state).toBe('submitting')

    await work()
    for (const { id } of [first, second]) {
      expect(await rowOf(id)).toMatchObject({
        state: 'failed',
        failureReason: TRANSFER_REASONS.destination_removed,
      })
      expect(await journalsOf(id)).toEqual(LOCK_UNDONE)
      expect(count('custody', id)).toBe(0)
    }
  })

  it('stops a send that was parked at its payout when the address went', async () => {
    const sent = await send(atProvider(ids.accepted))
    await work()
    await t.db
      .update(customers)
      .set({ status: 'restricted' })
      .where(eq(customers.id, sent.customer.id))
    await round(sent.id)
    expect((await rowOf(sent.id)).state).toBe('parked')
    expect((await recordOf(sent.id)).state).toBe('satisfied')

    await remove(sent)
    await t.db
      .update(customers)
      .set({ status: 'active' })
      .where(eq(customers.id, sent.customer.id))
    await resume(sent.id)
    await work()
    expect(await rowOf(sent.id)).toMatchObject({
      state: 'failed',
      failureReason: TRANSFER_REASONS.destination_removed,
    })
    expect(await journalsOf(sent.id)).toEqual(LOCK_UNDONE)
    expect(count('custody', sent.id)).toBe(0)
  })

  it('parks a send the custodian may have, and never gives its money back by itself', async () => {
    const custody = createMockCustody()
    watch(
      {},
      {
        async send(input) {
          await custody.send(input)
          throw new Error('socket hang up')
        },
      }
    )
    const sent = await send(OWN_WALLET)
    await work()
    expect((await rowOf(sent.id)).state).toBe('submitting')
    expect(count('custody', sent.id)).toBe(1)

    await remove(sent)
    await makeDue(sent.id)
    await work()
    for (let again = 0; again < 2; again += 1) {
      expect(await rowOf(sent.id)).toMatchObject({
        state: 'parked',
        parkedFrom: 'submitting',
        failureReason: TRANSFER_REASONS.destination_removed,
      })
      expect(
        (await timelineOf(t.db, 'transfer', sent.id)).at(-1)?.detail
      ).toEqual({ providerMayHave: true })
      // Carrying on parks it again
      await resume(sent.id)
      await work()
    }
    expect(count('custody', sent.id)).toBe(1)
    expect((await acusdOf(sent.customer.id)).locked).toBe(AMOUNT)
  })
})

describe('a person decides', () => {
  const inReview = async () => {
    const sent = await send(atProvider(null))
    await work()
    return sent
  }

  it('approves with how it was met, and the send goes out once', async () => {
    const { id } = await inReview()
    const answer = await decide(id, {
      action: 'approve',
      note: 'DATA_SENT_ANOTHER_WAY',
    })
    expect(answer).toMatchObject({ state: 'satisfied', method: 'approved' })
    expect((await rowOf(id)).state).toBe('submitting')
    await work()
    await work()
    expect(count('custody', id)).toBe(1)
    const [audit] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, id),
          eq(auditLog.action, 'transfers.travel_rule.approved')
        )
      )
    expect(audit).toMatchObject({ actorId: 'staff_one', severity: 'high' })
  })

  it('refuses a note that does not say how this record was met', async () => {
    const { id } = await inReview()
    await expect(
      decide(id, { action: 'approve', note: 'CONTROL_CONFIRMED' })
    ).rejects.toMatchObject({ status: 422, errors: [{ path: 'note' }] })
    expect((await recordOf(id)).state).toBe('in_review')
  })

  it('rejects, gives the money back once and tells the customer nothing of a review', async () => {
    const { id, customer } = await inReview()
    // While it waits, the customer reads what they would read anyway
    const waiting = await rowOf(id)
    expect(transferView(waiting)).toMatchObject({
      state: 'processing',
      failureCode: null,
    })
    const words = JSON.stringify(await transferTimeline(t.db, waiting))
    expect(words).toContain("Checking the recipient's details")
    expect(words).not.toMatch(/review|person|rule|staff/i)

    await decide(id, { action: 'reject', note: 'DETAILS_NOT_CONFIRMED' })
    const rejected = await rowOf(id)
    expect(rejected.state).toBe('rejected')
    expect(transferView(rejected).failureCode).toBe('NOT_COMPLETED')
    expect(JSON.stringify(await transferTimeline(t.db, rejected))).not.toMatch(
      /review|person|rule|staff|reject/i
    )
    expect(await journalsOf(id)).toEqual(LOCK_UNDONE)
    expect(await acusdOf(customer.id)).toEqual({ available: FUNDS, locked: 0n })
  })

  it('two reviewers decide once', async () => {
    const { id } = await inReview()
    const { version } = await recordOf(id)
    const results = await Promise.allSettled([
      decide(
        id,
        { action: 'approve', note: 'DATA_SENT_ANOTHER_WAY' },
        { version }
      ),
      decide(
        id,
        { action: 'reject', note: 'CUSTOMER_REQUEST' },
        { version, staff: 'staff_two' }
      ),
    ])
    const refused = results.filter((result) => result.status === 'rejected')
    expect(refused).toHaveLength(1)
    expect(refused[0].reason).toBeInstanceOf(ApiProblem)
    expect(refused[0].reason).toMatchObject({ code: 'STALE_RECORD' })
    await work()
    const { state } = await rowOf(id)
    expect(['submitted', 'rejected']).toContain(state)
    expect(count('custody', id)).toBe(state === 'submitted' ? 1 : 0)
  })

  it('cannot decide what is not in review, nor their own', async () => {
    const { id } = await send(atProvider(ids.accepted))
    await work()
    await expect(
      decide(id, { action: 'approve', note: 'DATA_SENT_ANOTHER_WAY' })
    ).rejects.toMatchObject({ code: 'TRAVEL_RULE_NOT_IN_REVIEW' })

    const own = await createTestCustomer(t, { userId: 'staff_two' })
    const mine = await send(atProvider(null), { customer: own })
    await work()
    await expect(
      decide(
        mine.id,
        { action: 'reject', note: 'CUSTOMER_REQUEST' },
        { staff: 'staff_two' }
      )
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })
})

describe('the names', () => {
  it('writes no name to audit, transitions, outbox, idempotency, holds or mock rows, nor to a log', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const details: AddressDetails = {
      ...atProvider(ids.accepted),
      recipient: 'other',
      recipientName: 'Nadia Ferro',
    }
    const accepted = await send(details)
    await work()
    await round(accepted.id)
    // A vendor that repeats the names it was sent when it fails
    watch({
      send: () =>
        Promise.reject(new Error('No route for Tessa Vale to Nadia Ferro')),
    })
    const failing = await send(details)
    await work(2)
    const errors = await t.db
      .select({ lastError: outboxEvents.lastError })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateId, failing.id),
          isNotNull(outboxEvents.lastError)
        )
      )
    expect(errors).toHaveLength(1)
    await makeDue(failing.id)
    await work(2)
    await decide(failing.id, { action: 'reject', note: 'CUSTOMER_REQUEST' })
    // And a screening provider that does
    screeningProvider.override({
      screen: () => Promise.reject(new Error('Cannot read NADIA FERRO')),
    })
    await send(details)
    await work()

    for (const table of [
      auditLog,
      stateTransitions,
      outboxEvents,
      idempotencyRecords,
      mockProviderRecords,
      screeningHolds,
      travelRuleRecords,
      transfers,
    ]) {
      const rows = JSON.stringify(
        await t.db.select().from(table),
        (_, value) => (typeof value === 'bigint' ? value.toString() : value)
      )
      expect(rows).not.toMatch(/Nadia|Ferro|Tessa/i)
    }
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/Nadia|Ferro|Tessa/i)
    // They are where they belong
    expect(await partiesOf(accepted.id)).toMatchObject({
      originatorName: 'Tessa Vale',
      recipientName: 'Nadia Ferro',
    })
  })

  it('purges names and keeps the record', async () => {
    const other: AddressDetails = {
      ...OWN_WALLET,
      recipient: 'other',
      recipientName: 'Nadia Ferro',
    }
    const ended = await send(other)
    const open = await send({
      ...other,
      ...atProvider(null),
      recipient: 'other',
      recipientName: 'Nadia Ferro',
    })
    await work()
    await round(ended.id)
    expect((await rowOf(ended.id)).state).toBe('settled')
    expect((await partiesOf(ended.id)).deleteAfter).toEqual(
      new Date(
        (await rowOf(ended.id)).completedAt!.getTime() + 1827 * 86_400_000
      )
    )
    await remove(ended)
    const removedAt = clock
    const later = (days: number) =>
      new Date(removedAt.getTime() + days * 86_400_000)
    const nameOf = async (id: string) =>
      (
        await t.db
          .select({ name: withdrawalDestinations.recipientName })
          .from(withdrawalDestinations)
          .where(eq(withdrawalDestinations.id, id))
      )[0].name

    await purgeTravelRuleNames(t.db, later(1826))
    expect(await partiesOf(ended.id)).toBeDefined()
    expect(await nameOf(ended.destinationId)).toBe('Nadia Ferro')

    expect(
      await purgeTravelRuleNames(t.db, later(1828))
    ).toBeGreaterThanOrEqual(2)
    expect(await partiesOf(ended.id)).toBeUndefined()
    expect(await nameOf(ended.destinationId)).toBeNull()
    expect((await recordOf(ended.id)).state).toBe('satisfied')
    // A send still under way, and an address still on a list, keep theirs
    expect(await partiesOf(open.id)).toBeDefined()
    expect(await nameOf(open.destinationId)).toBe('Nadia Ferro')
    expect(await purgeTravelRuleNames(t.db, later(1828))).toBe(0)
  })
})

describe('what the database refuses', () => {
  it('a record that waits with no reason, or is satisfied with no method, or sent with no reference', async () => {
    const { id } = await send(OWN_WALLET)
    for (const state of [
      'in_review',
      'satisfied',
      'sent',
      'declined',
    ] as const) {
      const error = await pgError(
        t.db
          .update(travelRuleRecords)
          .set({ state })
          .where(eq(travelRuleRecords.transferId, id))
      )
      expect(error.code, state).toBe('23514')
    }
  })

  it('details of an address that do not fit together', async () => {
    const { destinationId } = await send(OWN_WALLET)
    for (const patch of [
      { providerId: 'x', providerName: 'X' },
      { recipientName: 'Nadia Ferro' },
      { recipient: 'other' as const },
      { recipient: null },
      { heldBy: 'provider' as const, providerId: 'x' },
    ]) {
      const error = await pgError(
        t.db
          .update(withdrawalDestinations)
          .set(patch)
          .where(eq(withdrawalDestinations.id, destinationId))
      )
      expect(error.constraint, JSON.stringify(patch)).toBe(
        'withdrawal_destinations_details_check'
      )
    }
  })
})

it('counts a send behind a dead event as stuck', async () => {
  const before = await stuckTransfers(t.db)
  const { id } = await send(atProvider(ids.accepted))
  await work()
  await append(t.db, travelRuleDueEvent(id, 77))
  await t.db
    .update(outboxEvents)
    .set({ status: 'dead' })
    .where(
      and(
        inArray(outboxEvents.aggregateId, [id]),
        eq(outboxEvents.status, 'pending')
      )
    )
  expect(await stuckTransfers(t.db)).toBe(before + 1)
})
