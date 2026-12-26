import { eq, inArray } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import { TRANSFER_EVENTS } from '~domain/transfers/events'
import { outboxEvents, transfers } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  eventsLeft,
  pauseEvent,
  recordOf,
  sessionsWaiting,
  travelRuleStateOf,
  untilSomeoneWaits,
  untilTrue,
  watchLines,
  workBeside,
  workUntil,
  type Lines,
} from '~test/support/frozen-flows'
import {
  createWorld,
  moneyFlows,
  type Customer,
  type World,
} from '~test/support/money-flows'
import { callRoute } from '~test/support/route-caller'

import { DELETE as removeDestination } from '~app/api/v1/destinations/[destinationId]/route'

// What one customer has under way is handed over one at a time, because each
// hand-over has the customer's row to itself. Here two meet, on two instances
// of the app. What a freeze makes of that is in freeze.integration.test.ts.

let t: TestDb
let world: World
let lines: Lines

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  world = await createWorld(t)
})

afterAll(async () => {
  world.close()
  await t.close()
})

beforeEach(() => {
  lines = watchLines(t)
})

afterEach(() => lines.off())

const start = async (flow: string, who: Customer) =>
  (await world.ask(await moneyFlows[flow].start(world, who))).transfer.id

/** Starts a payout and takes it to a step of its own, which waits to run. */
async function startUpTo(step: string, flow: string, who: Customer) {
  await pauseEvent(t, step, true)
  const id = await start(flow, who)
  await workUntil(
    world,
    async () =>
      (await eventsLeft(t)).some(
        ({ type, aggregateId }) => type === step && aggregateId === id
      ),
    step
  )
  return id
}

/** The customer takes the address of a send off their list. */
function removeAddressOf(send: string, who: Customer) {
  const removal = { isOver: false, done: Promise.resolve(0) }
  removal.done = (async () => {
    const [{ destinationId }] = await t.db
      .select()
      .from(transfers)
      .where(eq(transfers.id, send))
    const { status } = await callRoute(removeDestination, who, {
      params: { destinationId: destinationId! },
    })
    removal.isOver = true
    return status
  })()
  return removal
}

describe('two hand-overs of one customer', () => {
  it('go one after the other, and neither has to be tried again', async () => {
    const who = await world.customerWith({})
    const ids = [await start('a deposit', who), await start('a deposit', who)]
    const { reached, letThrough } = lines.holdNext()
    const working = [workBeside(world)]
    await reached
    working.push(workBeside(world))
    await untilSomeoneWaits(t)
    const callsMeanwhile = lines.handOvers.length
    letThrough()
    await Promise.all(working)

    // Two that had shared the row, and both wanted it alone to book their
    // deposit, would have waited for each other until Postgres ended one
    const events = await t.db
      .select({
        attempts: outboxEvents.attempts,
        lastError: outboxEvents.lastError,
      })
      .from(outboxEvents)
      .where(inArray(outboxEvents.aggregateId, ids))
    expect(events).toEqual([
      { attempts: 1, lastError: null },
      { attempts: 1, lastError: null },
    ])
    expect(callsMeanwhile).toBe(0)
    expect(lines.handOvers).toHaveLength(2)
  })
})

describe('a send whose address the customer removes', () => {
  it.each([
    ['its payout', TRANSFER_EVENTS.cleared],
    ['telling the other provider', TRANSFER_EVENTS.travel_rule_due],
  ])(
    'stops, and holds nobody up, while %s waits for its turn',
    async (_, step) => {
      const who = await world.customerWith({
        cents: 100_00n,
        acusdCents: 100_00n,
      })
      await startUpTo(TRANSFER_EVENTS.cleared, 'a withdrawal', who)
      const send = await startUpTo(step, 'a send', who)
      for (const type of [TRANSFER_EVENTS.cleared, step]) {
        await pauseEvent(t, type, false)
      }
      const { reached, letThrough } = lines.holdNext()
      const working = [workBeside(world)]
      await reached
      working.push(workBeside(world))
      await untilSomeoneWaits(t)

      // The bank still has the withdrawal, and the send waits behind it. The
      // address is in nobody's hands yet
      const removal = removeAddressOf(send, who)
      await untilTrue(
        async () => removal.isOver || (await sessionsWaiting(t)) > 1,
        'the address to go, or to be waited for'
      )
      expect(removal.isOver).toBe(true)
      expect(await removal.done).toBe(200)

      const told = (await travelRuleStateOf(t, send))?.providerReference
      letThrough()
      await Promise.all(working)
      expect(await recordOf(t, send)).toMatchObject({
        state: 'failed',
        reason: 'DESTINATION_REMOVED',
      })
      expect(lines.handOvers).toMatchObject([{ what: 'payout' }])
      expect((await travelRuleStateOf(t, send))?.providerReference).toBe(told)
    }
  )

  it('has gone out when the custodian was called first', async () => {
    const who = await world.customerWith({ acusdCents: 100_00n })
    const send = await startUpTo(TRANSFER_EVENTS.cleared, 'a send', who)
    await pauseEvent(t, TRANSFER_EVENTS.cleared, false)
    const { reached, letThrough } = lines.holdNext()
    const working = workBeside(world)
    await reached
    const removal = removeAddressOf(send, who)
    await untilTrue(
      async () => removal.isOver || (await sessionsWaiting(t)) > 0,
      'the address to go, or to be waited for'
    )
    expect(removal.isOver).toBe(false)
    letThrough()
    await working
    expect(await removal.done).toBe(200)
    expect((await recordOf(t, send)).state).toBe('submitted')
  })
})
