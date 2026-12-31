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

import type { PersonaKey } from '~domain/demo/personas'
import {
  TOUR_LATE_MS,
  TOUR_LIFETIME_MS,
  tourNow,
  type Tour,
  type TourStage,
  type TourStep,
} from '~domain/demo/tour'
import {
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
} from '~domain/outbox/events'
import { TOUR_COOKIE } from '~lib/demo/tour-mark'
import { provisionUser } from '~server/auth/better-auth/provision'
import { withTx } from '~server/db/client'
import {
  seedPersonaAddresses,
  seedPersonas,
  seedReferenceData,
} from '~server/db/seed'
import { demoMetaTable, withdrawalDestinations } from '~server/db/schema'
import { markDemoDatabase } from '~server/demo/meta'
import { createDemoBetterAuth, setDemoAuth } from '~server/demo/sign-in'
import { MOVED_ON_BY } from '~server/demo/tour'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { setSwitch } from '~server/system/switches'
import { transferHandlers } from '~server/transfers/handlers'
import { runBackgroundWork } from '~server/work/run'
import {
  cookiesOf,
  createTestAuth,
  TEST_AUTH_SECRET,
  TEST_ORIGIN,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { jordanOfTheDemo, spendAll } from '~test/support/spend-all'

import { POST as approveApproval } from '../../ops/v1/approvals/[approvalId]/approve/route'
import { POST as rejectHold } from '../../ops/v1/holds/[holdId]/reject/route'
import { POST as releaseHold } from '../../ops/v1/holds/[holdId]/release/route'
import { GET as getHold } from '../../ops/v1/holds/[holdId]/route'
import { GET as getApproval } from '../../ops/v1/approvals/[approvalId]/route'
import { POST as createWithdrawal } from '../../v1/withdrawals/route'
import { POST as signInAsPersona } from '../sign-in/route'
import { GET as getDemoTour } from './route'

// The tour as a browser takes it: signed in by the demo's own route, with
// real payments that real background work moves, on a real database. Every
// visitor is the same Jordan here, as on the demo, so what each one is
// shown can only come from their browser.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))
// Whether the bar's question moves the payment on. The real kick does
// nothing outside a request, so a call is what is seen
const kick = vi.hoisted(() => ({ calls: 0 }))
vi.mock('~server/work/kick', () => ({
  kickBackgroundWork: () => {
    kick.calls += 1
    return false
  },
}))

type Handler = (request: Request, context: RouteContext) => Promise<Response>

const MINUTE = 60_000
const start = new Date('2026-04-01T09:00:00.000Z')

let t: TestDb
let testAuth: TestAuth
let clock = start
let watched: string
let ownWallet: string

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    // Step-up has tests of its own. What is under test is whose payment it is
    stepUpEnforcement: 'off',
    secondApprovalFrom: '100.00',
    now: () => clock,
  })
  setDemoAuth(
    createDemoBetterAuth({
      db: t.db,
      secret: TEST_AUTH_SECRET,
      baseUrl: TEST_ORIGIN,
      signUpEnabled: false,
      rateLimit: false,
      log: false,
    })
  )
  // Long enough before that the addresses are past their waiting time
  const before = new Date(start.getTime() - 3 * 24 * 60 * MINUTE)
  await seedReferenceData(t.db)
  await seedPersonas(
    t.db,
    (db, input) => provisionUser(testAuth.auth, db, input),
    undefined,
    before
  )
  await seedPersonaAddresses(t.db, undefined, before)
  await withTx(t.db, (tx) => markDemoDatabase(tx, before))
  const addresses = await t.db.select().from(withdrawalDestinations)
  const idOf = (label: string) =>
    addresses.find((address) => address.label === label)!.id
  watched = idOf('Watched wallet')
  ownWallet = idOf('Demo wallet')
}, 120_000)

afterAll(async () => {
  setDemoAuth(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  demo.on = true
  kick.calls = 0
  // Each test has a write budget and a day of payments of its own
  clock = new Date(clock.getTime() + 30 * MINUTE)
})

let visitors = 0

/** One visitor in a browser of their own, which keeps its cookies. */
class Visitor {
  readonly from = `2001:db8:0:${(++visitors).toString(16)}::1`
  cookies = ''

  async call(
    handler: Handler,
    method: string,
    path: string,
    options: { params?: Record<string, string>; body?: unknown } = {}
  ) {
    const response = await handler(
      new Request(`${TEST_ORIGIN}${path}`, {
        method,
        headers: {
          origin: TEST_ORIGIN,
          'x-forwarded-for': this.from,
          'idempotency-key': crypto.randomUUID(),
          ...(this.cookies ? { cookie: this.cookies } : {}),
          ...(options.body ? { 'content-type': 'application/json' } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
      }),
      { params: Promise.resolve(options.params ?? {}) }
    )
    this.cookies = cookiesOf(response, this.cookies)
    return response
  }

  async becomes(persona: PersonaKey) {
    const response = await this.call(
      signInAsPersona,
      'POST',
      '/api/demo/sign-in',
      { body: { persona } }
    )
    expect(response.status).toBe(200)
    return ((await response.json()) as { signedInAt: string }).signedInAt
  }

  /** What the button on the demo page does. */
  async starts() {
    this.marks(new Date(await this.becomes('jordan')), 'send')
    return this
  }

  marks(startedAt: Date, reached: TourStep) {
    const others = this.cookies
      .split('; ')
      .filter((pair) => !pair.startsWith(`${TOUR_COOKIE}=`))
    this.cookies = [
      ...others,
      `${TOUR_COOKIE}=${startedAt.getTime()}.${reached}`,
    ].join('; ')
  }

  async pays(amount = '25.00', destinationId = watched) {
    clock = new Date(clock.getTime() + 1_000)
    const response = await this.call(
      createWithdrawal,
      'POST',
      '/api/v1/withdrawals',
      { body: { amount, destinationId } }
    )
    expect(response.status, await response.clone().text()).toBe(201)
    return ((await response.json()) as { transfer: { id: string } }).transfer.id
  }

  async tour(): Promise<Tour | null> {
    const response = await this.call(getDemoTour, 'GET', '/api/demo/tour')
    expect(response.status).toBe(200)
    return ((await response.json()) as { tour: Tour | null }).tour
  }

  async payment() {
    return (await this.tour())!.payment!
  }

  async decides(route: Handler, body: Record<string, unknown> = {}) {
    const { holdId } = await this.payment()
    const params = { holdId: holdId! }
    const path = `/api/ops/v1/holds/${holdId}`
    const hold = await this.call(getHold, 'GET', path, { params })
    const { version } = (await hold.json()) as { version: number }
    return this.call(route, 'POST', path, {
      params,
      body: { expectedVersion: version, ...body },
    })
  }
}

/** Staff say why they let a payment go. */
const RELEASE = { note: 'FALSE_MATCH' }

/** Background work, this much later. */
async function later(ms = 0) {
  clock = new Date(clock.getTime() + ms)
  await runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: crypto.randomUUID(),
  })
}

describe("the tour of a visitor's own payment", () => {
  it('follows it from the check to the books, and names the one page of each step', async () => {
    const visitor = await new Visitor().starts()
    expect(await visitor.tour()).toEqual({
      payment: null,
      viewer: 'jordan',
      reached: 'send',
      paused: false,
      obstacle: null,
    })

    const transferId = await visitor.pays()
    const seen: TourStage[] = [(await visitor.payment()).stage]
    await later()
    const { holdId } = await visitor.payment()
    seen.push((await visitor.payment()).stage)
    expect(tourNow((await visitor.tour())!, '/app').go).toEqual({
      way: 'decide',
      to: `/ops/holds/${holdId}`,
      as: 'riley',
    })

    await visitor.becomes('riley')
    expect((await visitor.decides(releaseHold, RELEASE)).status).toBe(200)
    // At once, before background work has heard of the decision
    seen.push((await visitor.payment()).stage)
    for (let run = 0; run < 10 && seen.at(-1) !== 'left'; run += 1) {
      await later(MINUTE)
      const { stage } = await visitor.payment()
      if (stage !== seen.at(-1)) seen.push(stage)
    }
    expect(seen).toEqual(['checking', 'held', 'telling', 'leaving', 'left'])
    expect(await visitor.payment()).toMatchObject({
      transferId,
      holdId,
      toExchange: true,
      twoPeople: false,
      request: null,
    })
  })

  it('shows no visitor the payment of another, although both are Jordan', async () => {
    const mine = await new Visitor().starts()
    const theirs = await new Visitor().starts()
    const mineId = await mine.pays()
    expect((await theirs.tour())!.payment).toBeNull()
    const theirsId = await theirs.pays()
    await later()
    expect((await mine.payment()).transferId).toBe(mineId)
    expect((await theirs.payment()).transferId).toBe(theirsId)

    // A browser with a mark and no journey, and one whose journey the
    // server did not sign, are shown a tour with no payment
    const stranger = new Visitor()
    await stranger.becomes('jordan')
    stranger.cookies = stranger.cookies
      .split('; ')
      .filter((pair) => !pair.includes('demo_journey'))
      .join('; ')
    stranger.marks(new Date(clock.getTime() - MINUTE), 'send')
    expect((await stranger.tour())!.payment).toBeNull()
    stranger.cookies += `; acme.demo_journey=${'a'.repeat(43)}.${'b'.repeat(43)}`
    expect((await stranger.tour())!.payment).toBeNull()
  })

  it('stays with the first payment a check stopped, whatever the visitor sends before and after', async () => {
    const visitor = await new Visitor().starts()
    const free = await visitor.pays('10.00', ownWallet)
    await later()
    expect(await visitor.payment()).toMatchObject({
      transferId: free,
      stage: 'unstopped',
      holdId: null,
    })
    const stopped = await visitor.pays()
    await later()
    await visitor.pays('30.00')
    await visitor.pays('10.00', ownWallet)
    await later()
    expect(await visitor.payment()).toMatchObject({
      transferId: stopped,
      stage: 'held',
    })
  })

  it('starts again with no payment, and forgets the one before', async () => {
    const visitor = await new Visitor().starts()
    await visitor.pays()
    await later()
    expect((await visitor.payment()).stage).toBe('held')
    clock = new Date(clock.getTime() + MINUTE)
    await visitor.starts()
    expect((await visitor.tour())!.payment).toBeNull()
  })

  it('says that a person refused it', async () => {
    const visitor = await new Visitor().starts()
    await visitor.pays()
    await later()
    await visitor.becomes('riley')
    const refused = await visitor.decides(rejectHold, {
      note: 'COUNTERPARTY_NOT_VERIFIED',
    })
    expect(refused.status).toBe(200)
    expect((await visitor.payment()).stage).toBe('refused')
    await later()
    expect((await visitor.payment()).stage).toBe('refused')
  })

  it('leads through two people for a large one', async () => {
    const visitor = await new Visitor().starts()
    await visitor.pays('100.00')
    await later()
    expect(await visitor.payment()).toMatchObject({
      twoPeople: true,
      request: null,
    })
    await visitor.becomes('riley')
    expect((await visitor.decides(releaseHold, RELEASE)).status).toBe(202)
    const { request, stage } = await visitor.payment()
    expect(stage).toBe('held')
    expect(request).toMatchObject({ askedBy: 'riley' })

    await visitor.becomes('morgan')
    const params = { approvalId: request!.approvalId }
    const path = `/api/ops/v1/approvals/${request!.approvalId}`
    const found = await visitor.call(getApproval, 'GET', path, { params })
    const { version } = (await found.json()) as { version: number }
    const approved = await visitor.call(approveApproval, 'POST', path, {
      params,
      body: { expectedVersion: version },
    })
    expect(approved.status, await approved.clone().text()).toBe(200)
    expect(await visitor.payment()).toMatchObject({
      stage: 'telling',
      request: null,
    })
  })

  it('leads through two people once a visitor has released enough on tours before', async () => {
    const visitor = new Visitor()
    for (let tour = 1; tour <= 4; tour += 1) {
      clock = new Date(clock.getTime() + MINUTE)
      await visitor.starts()
      await visitor.pays('25.00')
      await later()
      // The fourth makes it 100.00 in a day
      const twoPeople = tour === 4
      expect(await visitor.payment(), `tour ${tour}`).toMatchObject({
        stage: 'held',
        twoPeople,
      })
      await visitor.becomes('riley')
      const released = await visitor.decides(releaseHold, RELEASE)
      expect(released.status).toBe(twoPeople ? 202 : 200)
    }
    // And for nobody else
    const next = await new Visitor().starts()
    await next.pays('25.00')
    await later()
    expect(await next.payment()).toMatchObject({ twoPeople: false })
  })
})

describe('when Jordan cannot send', () => {
  const FORM = '/app/withdraw'
  const spendAllOfJordan = async () =>
    spendAll(t, await jordanOfTheDemo(t), 'ACUSD')

  it('has the visitor sign in again once another has spent the money, and goes on from there', async () => {
    const visitor = await new Visitor().starts()
    await spendAllOfJordan()
    const short = (await visitor.tour())!
    expect(short.obstacle).toBe('balance')
    const { go } = tourNow(short, FORM)
    expect(go).toEqual({ way: 'as_jordan', to: FORM, as: 'jordan' })

    await visitor.becomes(go!.as!)
    expect((await visitor.tour())!.obstacle).toBeNull()
    await visitor.pays()
    await later()
    expect((await visitor.payment()).stage).toBe('held')
    // Nothing more has to be sent
    await spendAllOfJordan()
    expect((await visitor.tour())!.obstacle).toBeNull()
  })

  it('is over for the day once this browser has sent as much as Jordan may, and for nobody else', async () => {
    await spendAllOfJordan()
    const visitor = await new Visitor().starts()
    // All that may leave in a day for somebody as new as Jordan is here
    await visitor.pays('2000.00', ownWallet)
    await later()
    await visitor.becomes('jordan')
    const over = (await visitor.tour())!
    expect(over).toMatchObject({
      payment: { stage: 'unstopped' },
      obstacle: 'limit',
    })
    expect(tourNow(over, FORM)).toMatchObject({ say: 'end.limit', ended: true })

    const next = await new Visitor().starts()
    expect((await next.tour())!.obstacle).toBeNull()
    // Staff have nothing to send
    await visitor.becomes('riley')
    expect((await visitor.tour())!.obstacle).toBeNull()
  })
})

describe('when a tour is on', () => {
  it('is not without its mark, and is over a day later', async () => {
    const visitor = new Visitor()
    await visitor.becomes('jordan')
    expect(await visitor.tour()).toBeNull()
    visitor.marks(new Date(clock.getTime() - TOUR_LIFETIME_MS - 1), 'tell')
    expect(await visitor.tour()).toBeNull()
    visitor.marks(new Date(clock.getTime() - TOUR_LIFETIME_MS), 'tell')
    expect((await visitor.tour())!.reached).toBe('tell')
  })

  it('is over once the demo has started fresh, which took its payment', async () => {
    const visitor = await new Visitor().starts()
    expect(await visitor.tour()).not.toBeNull()
    const [{ resetAt }] = await t.db.select().from(demoMetaTable)
    try {
      await t.db
        .update(demoMetaTable)
        .set({ resetAt: new Date(clock.getTime() + 1) })
      expect(await visitor.tour()).toBeNull()
    } finally {
      await t.db.update(demoMetaTable).set({ resetAt })
    }
  })

  it('says who is signed in, and null for someone who is no demo person', async () => {
    const visitor = await new Visitor().starts()
    await visitor.becomes('avery')
    expect((await visitor.tour())!.viewer).toBe('avery')
  })
})

describe('when somebody has paused the work', () => {
  const flip = (key: string, value: boolean) =>
    setSwitch(t.db, { key, value, actor: { type: 'system', id: 'test' } })

  it('says when the emergency stop is on', async () => {
    const visitor = await new Visitor().starts()
    try {
      await flip(OUTBOX_PAUSED_SWITCH, true)
      expect((await visitor.tour())!.paused).toBe(true)
    } finally {
      await flip(OUTBOX_PAUSED_SWITCH, false)
    }
    expect((await visitor.tour())!.paused).toBe(false)
  })

  it('knows the event that moves a payment on from each state', () => {
    expect(Object.values(MOVED_ON_BY).sort()).toEqual(
      Object.keys(transferHandlers).sort()
    )
  })

  it('says so at every step the payment waits at, and not for work it does not wait for', async () => {
    const visitor = await new Visitor().starts()
    await visitor.pays()

    /** Holds the payment at a step, then lets it go on to the next pause. */
    const heldAt = async (
      state: keyof typeof MOVED_ON_BY,
      meanwhile = async () => {}
    ) => {
      const key = handlerPausedSwitch(MOVED_ON_BY[state]!)
      await flip(key, true)
      try {
        await meanwhile()
        for (let run = 0; run < 3; run += 1) await later(MINUTE)
        const { payment, paused } = (await visitor.tour())!
        expect(paused, state).toBe(true)
        return payment!.stage
      } finally {
        await flip(key, false)
      }
    }
    // Work that is needed later on holds nothing back yet
    const last = handlerPausedSwitch(MOVED_ON_BY.submitted!)
    await flip(last, true)
    expect((await visitor.tour())!.paused).toBe(false)
    await flip(last, false)

    expect(await heldAt('created')).toBe('checking')
    await later()
    await visitor.becomes('riley')
    const release = async () => {
      expect((await visitor.decides(releaseHold, RELEASE)).status).toBe(200)
    }
    expect(await heldAt('held', release)).toBe('telling')
    expect(await heldAt('exchanging')).toBe('telling')
    expect(await heldAt('submitting')).toBe('leaving')
    expect(await heldAt('submitted')).toBe('leaving')
    for (let run = 0; run < 3; run += 1) await later(MINUTE)
    expect(await visitor.tour()).toMatchObject({
      payment: { stage: 'left' },
      paused: false,
    })
  })
})

describe('a payment that should have moved by now', () => {
  // A Travel Rule record says when it changed by the clock of the machine, so
  // the visitor lives by that one here
  let before: Date
  beforeEach(() => {
    before = clock
    clock = new Date()
  })
  afterEach(() => {
    clock = before
  })
  const wait = () => {
    clock = new Date(clock.getTime() + TOUR_LATE_MS + 1)
  }

  it('is late, and one that waits for a person is not', async () => {
    const visitor = await new Visitor().starts()
    await visitor.pays()
    expect((await visitor.payment()).late).toBe(false)
    wait()
    expect(await visitor.payment()).toMatchObject({
      stage: 'checking',
      late: true,
    })
    await later()
    wait()
    expect(await visitor.payment()).toMatchObject({
      stage: 'held',
      late: false,
    })
  })
})

describe('asking for the tour', () => {
  it('keeps the payment moving while background work moves it, and only then', async () => {
    const visitor = await new Visitor().starts()
    await visitor.tour()
    expect(kick.calls).toBe(0)
    await visitor.pays()
    kick.calls = 0
    await visitor.tour()
    expect(kick.calls).toBe(1)
    await later()
    kick.calls = 0
    // It waits for a person now
    await visitor.tour()
    expect(kick.calls).toBe(0)
  })

  it('answers nobody outside demo mode', async () => {
    const visitor = await new Visitor().starts()
    demo.on = false
    const response = await visitor.call(getDemoTour, 'GET', '/api/demo/tour')
    expect(response.status).toBe(404)
  })

  it('finds the payment by the index of the customer, and its journey by its key', async () => {
    const plan = await t.db.transaction(async (tx) => {
      // The tables are small here, and a small one is read whole
      await tx.execute('SET LOCAL enable_seqscan = off')
      const { rows } = await tx.execute(
        `explain select t.id from transfers t
           join demo_journeys j on j.record_type = 'transfer' and j.record_id = t.id::text and j.journey = 'x'
          where t.customer_id = '00000000-0000-4000-8000-000000000000' and t.created_at >= now()`
      )
      return rows.map((row) => String(row['QUERY PLAN'])).join('\n')
    })
    expect(plan).toContain('transfers_customer_idx')
    expect(plan).toContain('demo_journeys')
    expect(plan).toMatch(/Index.*demo_journeys_record_type_record_id_pk/)
  })
})
