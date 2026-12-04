import { and, eq } from 'drizzle-orm'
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

import { WITHHELD_LAST_ERROR } from '~domain/outbox/last-error'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { outboxEvents } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { createDeposit } from '~server/transfers/create'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { GET as getOutboxEventRoute } from '../../app/api/ops/v1/outbox/events/[eventId]/route'
import { GET as getOpsTransferRoute } from '../../app/api/ops/v1/transfers/[transferId]/route'

// In the demo anyone can be staff, so the last error of an event that was
// not a provider's shows a fixed sentence, on the event's own page and
// among a transfer's events: a database error can name a host or a role.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))
vi.mock('~server/work/kick', () => ({ kickBackgroundWork: () => false }))

const DATABASE_ERROR =
  'error: password authentication failed for user "app_role" on host db.internal [28P01]'

let t: TestDb
let memory: MemoryAuth
let admin: string
let transferId: string
let eventId: string

beforeAll(async () => {
  t = await createTestDb()
  memory = createMemoryAuth()
  admin = memory.addUser().id
  await withTx(t.db, (tx) =>
    setRoles(tx, { userId: admin, roles: ['ops_admin'], grantedBy: 'test' })
  )
  const customer = await createTestCustomer(t)
  const { transfer } = await withTx(t.db, (tx) =>
    createDeposit(tx, {
      customerId: customer.id,
      amount: 25_00n,
      fundingSourceId: 'fs_demo_checking',
      actor: { type: 'user', id: customer.userId },
      now: new Date(),
    })
  )
  transferId = transfer.id
  const [event] = await t.db
    .update(outboxEvents)
    .set({ attempts: 3, lastError: DATABASE_ERROR })
    .where(
      and(
        eq(outboxEvents.aggregateType, 'transfer'),
        eq(outboxEvents.aggregateId, transferId)
      )
    )
    .returning({ eventId: outboxEvents.eventId })
  eventId = event.eventId
})

afterAll(() => t.close())

beforeEach(() => {
  demo.on = true
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
    now: () => new Date(),
  })
})

afterEach(() => setRouteRuntime(undefined))

type Handler = (
  request: Request,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>

async function read(
  route: Handler,
  path: string,
  params: Record<string, string>
) {
  const { headers } = memory.signIn(admin)
  const response = await route(
    new Request(`http://localhost:3000${path}`, { headers }),
    { params: Promise.resolve(params) }
  )
  expect(response.status).toBe(200)
  return response.json() as Promise<Record<string, unknown>>
}

const eventPage = () =>
  read(getOutboxEventRoute as Handler, `/api/ops/v1/outbox/events/${eventId}`, {
    eventId,
  })
const transferPage = () =>
  read(getOpsTransferRoute as Handler, `/api/ops/v1/transfers/${transferId}`, {
    transferId,
  })

const lastErrorAmongEvents = (body: Record<string, unknown>) =>
  (body.events as { id: string; lastError: string | null }[]).find(
    (event) => event.lastError !== null
  )?.lastError

describe("an event's last error in demo mode", () => {
  it('is the fixed sentence on the event page', async () => {
    const body = await eventPage()
    expect(body.lastError).toBe(WITHHELD_LAST_ERROR)
    expect(JSON.stringify(body)).not.toMatch(/app_role|db\.internal/)
  })

  it("is the fixed sentence among a transfer's events", async () => {
    const body = await transferPage()
    expect(lastErrorAmongEvents(body)).toBe(WITHHELD_LAST_ERROR)
    expect(JSON.stringify(body)).not.toMatch(/app_role|db\.internal/)
  })

  it('is its first line with demo mode off, on both pages', async () => {
    demo.on = false
    expect((await eventPage()).lastError).toBe(DATABASE_ERROR)
    expect(lastErrorAmongEvents(await transferPage())).toBe(DATABASE_ERROR)
  })
})
