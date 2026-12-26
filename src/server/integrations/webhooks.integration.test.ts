import { and, asc, eq, sql } from 'drizzle-orm'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  ANNOUNCEMENT_AGGREGATE,
  DELIVERY_AGGREGATE,
  MAX_WEBHOOK_TRIES,
  WEBHOOK_RETRY_WAITS_MS,
} from '~domain/integrations/webhooks'
import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { withTx } from '~server/db/client'
import {
  demoWebhookReceipts,
  integrationEvents,
  outboxEvents,
  webhookAttempts,
  webhookDeliveries,
  webhookEndpoints,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { createDeposit } from '~server/transfers/create'
import { failTransfer, lockTransfer } from '~server/transfers/moves'
import { createSweeperRegistry, runBackgroundWork } from '~server/work'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { sealSecret } from './secret-box'
import {
  WEBHOOK_TIMEOUT_MS,
  type SendResult,
  type WebhookMessage,
} from './send'
import { newWebhookSecret, verifyWebhook } from './signature'

// The call to the other system is the one thing replaced: what it
// answers is up to each test. In demo mode it must never be made.
const calls: WebhookMessage[] = []
let answer: () => SendResult | Promise<SendResult> = () => ok
const ok: SendResult = { outcome: 'delivered', statusCode: 204, durationMs: 7 }
const down: SendResult = {
  outcome: 'http_status',
  statusCode: 503,
  durationMs: 9,
}
vi.mock('./send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./send')>()),
  sendWebhook: async (message: WebhookMessage) => {
    calls.push(message)
    return answer()
  },
}))
const demo = { on: false }
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

let t: TestDb
let clock = new Date('2026-03-02T10:00:00.000Z')
const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms)
}

beforeAll(async () => {
  t = await createTestDb()
  setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => clock })
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(async () => {
  calls.length = 0
  answer = () => ok
  demo.on = false
  // Every endpoint of an earlier test is paused, so each starts alone
  await t.db.update(webhookEndpoints).set({ status: 'paused' })
})

const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
    now: () => clock,
  })

async function addEndpoint(
  options: {
    types?: ('transfer.settled' | 'transfer.failed' | 'transfer.returned')[]
    previous?: { secret: string; until: Date }
  } = {}
) {
  const id = crypto.randomUUID()
  const secret = newWebhookSecret()
  await t.db.insert(webhookEndpoints).values({
    id,
    url: 'https://hooks.example.org/in',
    eventTypes: options.types ?? ['transfer.failed'],
    secretBox: sealSecret(secret, id),
    previousSecretBox: options.previous
      ? sealSecret(options.previous.secret, id)
      : null,
    previousSecretUntil: options.previous?.until ?? null,
    createdBy: 'staff-1',
  })
  return { id, secret }
}

/** A deposit that the bank refused: it fails, and is told as failed. */
async function failedDeposit(cents = 123_45n) {
  const customer = await createTestCustomer(t)
  return withTx(t.db, async (tx) => {
    const { transfer } = await createDeposit(tx, {
      customerId: customer.id,
      amount: cents,
      fundingSourceId: 'fs_demo_checking',
      actor: { type: 'system' },
      trigger: 'system',
      now: clock,
    })
    const locked = await lockTransfer(tx, transfer.id)
    return failTransfer(tx, locked!, {
      to: 'failed',
      reason: TRANSFER_REASONS.provider_failed,
      now: clock,
    })
  })
}

const deliveriesOf = (endpointId: string) =>
  t.db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.endpointId, endpointId))

const eventsOf = (aggregateType: string, aggregateId: string) =>
  t.db
    .select({
      type: outboxEvents.type,
      status: outboxEvents.status,
      attempts: outboxEvents.attempts,
    })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, aggregateType),
        eq(outboxEvents.aggregateId, aggregateId)
      )
    )
    .orderBy(asc(outboxEvents.id))

const attemptsOf = (deliveryId: string) =>
  t.db
    .select()
    .from(webhookAttempts)
    .where(eq(webhookAttempts.deliveryId, deliveryId))
    .orderBy(asc(webhookAttempts.id))

describe('a transfer that ends', () => {
  it('is published once, with the state a customer sees, and sent signed', async () => {
    const endpoint = await addEndpoint()
    const transfer = await failedDeposit(123_45n)
    await work()

    const [event] = await t.db
      .select()
      .from(integrationEvents)
      .where(eq(integrationEvents.transferId, transfer.id))
    expect(event).toMatchObject({ type: 'transfer.failed', state: 'failed' })
    // When the move happened on the app's clock, not when it was told
    expect(event.occurredAt).toEqual(clock)

    expect(calls).toHaveLength(1)
    const [call] = calls
    expect(JSON.parse(call.body)).toEqual({
      id: event.id,
      type: 'transfer.failed',
      timestamp: event.occurredAt.toISOString(),
      data: {
        transferId: transfer.id,
        customerId: transfer.customerId,
        state: 'failed',
        amount: '123.45',
        currency: 'USD',
      },
    })
    expect(call.headers['webhook-id']).toBe(event.id)
    expect(call.headers['webhook-timestamp']).toBe(
      String(Math.floor(clock.getTime() / 1000))
    )
    expect(
      verifyWebhook({
        secret: endpoint.secret,
        headers: call.headers,
        body: call.body,
        now: clock,
      })
    ).toBe(true)

    const [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({ state: 'delivered', tries: 1 })
    const attempts = await attemptsOf(delivery.id)
    expect(attempts).toEqual([
      expect.objectContaining({
        outcome: 'delivered',
        statusCode: 204,
        durationMs: 7,
        twoSignatures: false,
      }),
    ])

    // Run again: nothing more is sent
    await work()
    expect(calls).toHaveLength(1)
  })

  it('sends nothing to an endpoint that did not ask for the type', async () => {
    const endpoint = await addEndpoint({ types: ['transfer.settled'] })
    await failedDeposit()
    await work()
    expect(calls).toHaveLength(0)
    expect(await deliveriesOf(endpoint.id)).toEqual([])
  })

  it('makes no delivery for a paused endpoint', async () => {
    const endpoint = await addEndpoint()
    await t.db
      .update(webhookEndpoints)
      .set({ status: 'paused' })
      .where(eq(webhookEndpoints.id, endpoint.id))
    await failedDeposit()
    await work()
    expect(await deliveriesOf(endpoint.id)).toEqual([])
  })

  it('keeps the outbox of the transfer free of webhooks', async () => {
    const endpoint = await addEndpoint()
    const transfer = await failedDeposit()
    answer = () => down
    await work()

    // The transfer's own events are done, and none of them is a webhook's
    const own = await eventsOf(TRANSFER_AGGREGATE, transfer.id)
    expect(own.length).toBeGreaterThan(0)
    expect(own.filter((event) => event.status !== 'done')).toEqual([])
    expect(
      own.filter((event) => event.type.startsWith('integrations.'))
    ).toEqual([])
    // The announcement is under an aggregate of its own, and done
    expect(await eventsOf(ANNOUNCEMENT_AGGREGATE, transfer.id)).toEqual([
      { type: 'integrations.announce', status: 'done', attempts: 1 },
    ])
    // The try ran under its delivery, in its lane, and failed there
    // without failing the event
    const [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({ state: 'waiting', tries: 1 })
    expect(await eventsOf(DELIVERY_AGGREGATE, delivery.id)).toEqual([
      { type: 'integrations.deliver', status: 'done', attempts: 1 },
    ])
  })
})

describe('a delivery that fails', () => {
  it('is tried again after a growing wait, then given up', async () => {
    const endpoint = await addEndpoint()
    await failedDeposit()
    answer = () => down
    await work()
    let [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({ state: 'waiting', tries: 1 })
    expect(delivery.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(
      clock.getTime() + WEBHOOK_RETRY_WAITS_MS[0]
    )

    // Not due yet: nothing goes out
    advance(WEBHOOK_RETRY_WAITS_MS[0] / 2)
    await work()
    expect(calls).toHaveLength(1)

    for (const wait of WEBHOOK_RETRY_WAITS_MS) {
      advance(wait * 1.1 + 1_000)
      await work()
    }
    ;[delivery] = await deliveriesOf(endpoint.id)
    expect(calls).toHaveLength(MAX_WEBHOOK_TRIES)
    expect(delivery).toMatchObject({
      state: 'failed',
      tries: MAX_WEBHOOK_TRIES,
      nextAttemptAt: null,
    })
    expect(await attemptsOf(delivery.id)).toHaveLength(MAX_WEBHOOK_TRIES)

    // And after the last try, nothing more
    advance(48 * 60 * 60_000)
    await work()
    expect(calls).toHaveLength(MAX_WEBHOOK_TRIES)
    // Every try carried the same id, for the receiver to tell a repeat
    expect(new Set(calls.map((call) => call.headers['webhook-id'])).size).toBe(
      1
    )
  })

  it('waits while its endpoint is paused, and goes once it is resumed', async () => {
    const endpoint = await addEndpoint()
    await failedDeposit()
    answer = () => down
    await work()
    await t.db
      .update(webhookEndpoints)
      .set({ status: 'paused' })
      .where(eq(webhookEndpoints.id, endpoint.id))
    answer = () => ok
    advance(60 * 60_000)
    await work()
    expect(calls).toHaveLength(1)

    await t.db
      .update(webhookEndpoints)
      .set({ status: 'active' })
      .where(eq(webhookEndpoints.id, endpoint.id))
    await work()
    expect(calls).toHaveLength(2)
    const [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({ state: 'delivered', tries: 2 })
  })

  it('records a secret that does not open, and sends nothing', async () => {
    const endpoint = await addEndpoint()
    await t.db
      .update(webhookEndpoints)
      .set({ secretBox: sealSecret('x', endpoint.id, 'another root secret') })
      .where(eq(webhookEndpoints.id, endpoint.id))
    await failedDeposit()
    await work()
    expect(calls).toHaveLength(0)
    const [delivery] = await deliveriesOf(endpoint.id)
    expect(await attemptsOf(delivery.id)).toEqual([
      expect.objectContaining({
        outcome: 'secret_unreadable',
        statusCode: null,
      }),
    ])
  })
})

const eventsOfDelivery = (deliveryId: string) =>
  t.db
    .select({ status: outboxEvents.status, attempts: outboxEvents.attempts })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, DELIVERY_AGGREGATE),
        eq(outboxEvents.aggregateId, deliveryId)
      )
    )

/** Makes the next run of the delivery's try the outbox's last attempt. */
const lastAttemptNext = (deliveryId: string) =>
  t.db
    .update(outboxEvents)
    .set({ attempts: DEFAULT_MAX_ATTEMPTS - 1, nextAttemptAt: sql`now()` })
    .where(
      and(
        eq(outboxEvents.aggregateType, DELIVERY_AGGREGATE),
        eq(outboxEvents.aggregateId, deliveryId),
        eq(outboxEvents.status, 'pending')
      )
    )

describe('a try that an error in the app stops', () => {
  const broken = () => {
    throw new Error('The sender broke')
  }

  it('is retried by the outbox, then counted as a failed try, and the next goes on time', async () => {
    const endpoint = await addEndpoint()
    await failedDeposit()
    answer = broken
    await work()
    let [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({ state: 'waiting', tries: 0 })
    expect(await eventsOfDelivery(delivery.id)).toEqual([
      { status: 'pending', attempts: 1 },
    ])

    // On the outbox's last attempt the try is recorded, and the event
    // ends done instead of dead
    await lastAttemptNext(delivery.id)
    await work()
    ;[delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({ state: 'waiting', tries: 1 })
    expect(delivery.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(
      clock.getTime() + WEBHOOK_RETRY_WAITS_MS[0]
    )
    expect(await attemptsOf(delivery.id)).toEqual([
      expect.objectContaining({ outcome: 'app_error', statusCode: null }),
    ])
    expect(await eventsOfDelivery(delivery.id)).toEqual([
      { status: 'done', attempts: DEFAULT_MAX_ATTEMPTS },
    ])

    // The next try goes out on the delivery's own schedule
    answer = () => ok
    advance(WEBHOOK_RETRY_WAITS_MS[0] * 1.1 + 1_000)
    await work()
    ;[delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({ state: 'delivered', tries: 2 })
  })

  it('ends the delivery failed when it was the last try, so it can be sent again', async () => {
    const endpoint = await addEndpoint()
    await failedDeposit()
    answer = broken
    await work()
    const [waiting] = await deliveriesOf(endpoint.id)
    await t.db
      .update(webhookDeliveries)
      .set({ tries: MAX_WEBHOOK_TRIES - 1 })
      .where(eq(webhookDeliveries.id, waiting.id))
    await lastAttemptNext(waiting.id)
    await work()
    const [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({
      state: 'failed',
      tries: MAX_WEBHOOK_TRIES,
      nextAttemptAt: null,
    })
    expect(await eventsOfDelivery(delivery.id)).toEqual([
      { status: 'done', attempts: DEFAULT_MAX_ATTEMPTS },
    ])
  })
})

describe('an endpoint that breaks or hangs', () => {
  /** Everything the run did went through: no event dead, no sweeper failed. */
  const allWent = (run: Awaited<ReturnType<typeof work>>) => {
    expect(run.outbox.dead).toBe(0)
    expect(run.failed).toBe(0)
    expect(run.sweepers.filter((sweeper) => sweeper.status !== 'done')).toEqual(
      []
    )
  }

  /** Every event of the transfer's own and of its announcement is done. */
  async function expectToldAndDone(transferId: string) {
    const own = await eventsOf(TRANSFER_AGGREGATE, transferId)
    expect(own.length).toBeGreaterThan(0)
    expect(own.filter((event) => event.status !== 'done')).toEqual([])
    expect(await eventsOf(ANNOUNCEMENT_AGGREGATE, transferId)).toEqual([
      expect.objectContaining({ status: 'done' }),
    ])
  }

  it("sends no webhook from the drain a run starts with, which takes the money's own work", async () => {
    const endpoint = await addEndpoint()
    const transfer = await failedDeposit()
    // A run as the app starts it, without the sweepers that come after
    // its drain. The webhook sweeper is one of them, so whatever is
    // sent here was sent by the drain.
    const run = await runBackgroundWork(t.db, {
      budgetMs: 20_000,
      workerId: `test:${crypto.randomUUID()}`,
      now: () => clock,
      sweepers: createSweeperRegistry(),
    })
    expect(run.outbox.dead).toBe(0)
    expect(run.sweepers).toEqual([])
    await expectToldAndDone(transfer.id)

    // The delivery is queued for its own lane, and nobody was called
    const [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery).toMatchObject({ state: 'waiting', tries: 0 })
    expect(await eventsOf(DELIVERY_AGGREGATE, delivery.id)).toEqual([
      expect.objectContaining({ status: 'pending', attempts: 0 }),
    ])
    expect(calls).toEqual([])
  })

  it("lets the transfer's work finish when its sender throws, and runs its try again", async () => {
    const endpoint = await addEndpoint()
    answer = () => {
      throw new Error('The sender broke')
    }
    const first = await failedDeposit()
    allWent(await work())
    await expectToldAndDone(first.id)
    const [waiting] = await deliveriesOf(endpoint.id)
    expect(waiting).toMatchObject({ state: 'waiting', tries: 0 })
    expect(await eventsOf(DELIVERY_AGGREGATE, waiting.id)).toEqual([
      expect.objectContaining({ status: 'pending', attempts: 1 }),
    ])

    // The next transfer to end goes through the main drain as ever
    const second = await failedDeposit()
    allWent(await work())
    await expectToldAndDone(second.id)
    expect(await deliveriesOf(endpoint.id)).toHaveLength(2)

    // Once the outbox's wait has run out, each try runs again
    answer = () => ok
    await t.db
      .update(outboxEvents)
      .set({ nextAttemptAt: sql`now()` })
      .where(
        and(
          eq(outboxEvents.aggregateType, DELIVERY_AGGREGATE),
          eq(outboxEvents.status, 'pending')
        )
      )
    await work()
    expect(
      (await deliveriesOf(endpoint.id)).map((delivery) => delivery.state)
    ).toEqual(['delivered', 'delivered'])
  })

  it(
    "lets the transfer's work finish when its sender hangs until the deadline, and tries again on time",
    async () => {
      const endpoint = await addEndpoint()
      answer = async () => {
        await new Promise((resolve) => setTimeout(resolve, WEBHOOK_TIMEOUT_MS))
        return {
          outcome: 'timeout',
          statusCode: null,
          durationMs: WEBHOOK_TIMEOUT_MS,
        }
      }
      const transfer = await failedDeposit()
      allWent(await work())
      await expectToldAndDone(transfer.id)
      let [delivery] = await deliveriesOf(endpoint.id)
      expect(delivery).toMatchObject({ state: 'waiting', tries: 1 })
      expect(await attemptsOf(delivery.id)).toEqual([
        expect.objectContaining({ outcome: 'timeout' }),
      ])
      expect(delivery.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(
        clock.getTime() + WEBHOOK_RETRY_WAITS_MS[0]
      )

      // Not before its wait, and then on the next run after it
      answer = () => ok
      advance(WEBHOOK_RETRY_WAITS_MS[0] / 2)
      await work()
      expect(calls).toHaveLength(1)
      advance(WEBHOOK_RETRY_WAITS_MS[0])
      await work()
      ;[delivery] = await deliveriesOf(endpoint.id)
      expect(delivery).toMatchObject({ state: 'delivered', tries: 2 })
      expect(calls).toHaveLength(2)
    },
    WEBHOOK_TIMEOUT_MS * 4
  )
})

describe('a rotation', () => {
  it('signs with both secrets during the overlap, and with one after', async () => {
    const old = newWebhookSecret()
    const endpoint = await addEndpoint({
      previous: { secret: old, until: new Date(clock.getTime() + 60_000) },
    })
    await failedDeposit()
    await work()
    const [first] = calls
    expect(first.headers['webhook-signature'].split(' ')).toHaveLength(2)
    for (const secret of [endpoint.secret, old]) {
      expect(
        verifyWebhook({
          secret,
          headers: first.headers,
          body: first.body,
          now: clock,
        })
      ).toBe(true)
    }

    advance(120_000)
    await failedDeposit()
    await work()
    const second = calls[1]
    expect(second.headers['webhook-signature'].split(' ')).toHaveLength(1)
    expect(
      verifyWebhook({
        secret: old,
        headers: second.headers,
        body: second.body,
        now: clock,
      })
    ).toBe(false)
  })

  it('signs with the new secret alone when the old one no longer opens', async () => {
    // The old secret was sealed before AUTH_SECRET was replaced
    const endpoint = await addEndpoint()
    await t.db
      .update(webhookEndpoints)
      .set({
        previousSecretBox: sealSecret(
          newWebhookSecret(),
          endpoint.id,
          'an earlier root secret'
        ),
        previousSecretUntil: new Date(clock.getTime() + 60_000),
      })
      .where(eq(webhookEndpoints.id, endpoint.id))
    await failedDeposit()
    await work()

    expect(calls).toHaveLength(1)
    const [call] = calls
    expect(call.headers['webhook-signature'].split(' ')).toHaveLength(1)
    expect(
      verifyWebhook({
        secret: endpoint.secret,
        headers: call.headers,
        body: call.body,
        now: clock,
      })
    ).toBe(true)
    const [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery.state).toBe('delivered')
    expect(await attemptsOf(delivery.id)).toEqual([
      expect.objectContaining({ outcome: 'delivered', twoSignatures: false }),
    ])
  })
})

describe('in demo mode', () => {
  it('goes to the sink inside the app, never out, whatever the URL', async () => {
    demo.on = true
    const endpoint = await addEndpoint({ types: ['transfer.failed'] })
    await t.db
      .update(webhookEndpoints)
      .set({ url: 'https://169.254.169.254/latest/meta-data/' })
      .where(eq(webhookEndpoints.id, endpoint.id))
    await failedDeposit()
    await work()
    expect(calls).toHaveLength(0)
    const [delivery] = await deliveriesOf(endpoint.id)
    expect(delivery.state).toBe('delivered')
    const [receipt] = await t.db
      .select()
      .from(demoWebhookReceipts)
      .where(eq(demoWebhookReceipts.deliveryId, delivery.id))
    expect(receipt).toMatchObject({ signatureChecked: true, answered: 200 })
    expect(JSON.parse(receipt.body)).toMatchObject({ type: 'transfer.failed' })
  })
})
