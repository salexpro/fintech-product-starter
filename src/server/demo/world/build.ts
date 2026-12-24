import 'server-only'

import { eq } from 'drizzle-orm'

import { ALERT_TIMINGS } from '~domain/alerts/timings'
import { CONVERSION_POLLING_MAX_AGE_MS } from '~domain/conversions/conversion'
import { DEMO_WEBHOOK_URL } from '~domain/demo/limits'
import { personaByKey } from '~domain/demo/personas'
import { WEBHOOK_EVENT_TYPES } from '~domain/integrations/webhooks'
import { ORDER_POLLING_MAX_AGE_MS } from '~domain/orders/limits'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import type { OutboxSwitchNote } from '~domain/outbox/ops-gate'
import { TRANSFER_EVENTS } from '~domain/transfers/events'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import type { WalletHolder } from '~domain/travel-rule/details'
import { endScheduledRun, runWatch } from '~server/alerts'
import { takeAlert } from '~server/alerts/ops'
import { fileApproval } from '~server/approvals/store'
import { writeAudit } from '~server/audit/write'
import { getAuthAdapter } from '~server/auth'
import { submitBusinessApplication } from '~server/business/customer'
import type { Customer } from '~server/customers/customers'
import type { Tx } from '~server/db/client'
import { alerts, webhookEndpoints } from '~server/db/schema'
import { getRouteRuntime, withRouteRuntime } from '~server/http/runtime'
import { sealSecret } from '~server/integrations/secret-box'
import { newWebhookSecret } from '~server/integrations/signature'
import { applicationById } from '~server/onboarding/applications'
import { submitApplication } from '~server/onboarding/customer'
import { queueCheckNow } from '~server/onboarding/sweeper'
import { PROVIDER_ERROR_CODES, ProviderError } from '~server/providers/errors'
import { kycSandbox } from '~server/providers/kyc'
import { SCREENING_PROVIDER_DEADLINE_MS } from '~server/providers/screening/port'
import { statementSandbox } from '~server/providers/statements'
import { setSwitch } from '~server/system/switches'
import { addDestination } from '~server/transfers/destinations'
import { lockTransfer } from '~server/transfers/moves'
import { newWorkerId } from '~server/work/run'

import {
  buy,
  CHECKING,
  customerOf,
  deposit,
  mint,
  openWorldCustomer,
  SAVINGS,
  send,
  withdraw,
} from './acts'
import {
  DANA_DEPOSIT,
  fillingLimit,
  JORDAN_STORY,
  KOFI_WALLET,
  MARA_WALLET,
  MILA_BUSINESS,
  neverFillingLimit,
  NOOR_ANSWERS,
  QUEUE_STORIES,
  WORLD_CUSTOMERS,
  worldCustomer,
  UNKNOWN_CREDIT,
  type WorldCustomerKey,
} from './cast'
import { checkWorld } from './check'
import {
  drainOnly,
  inWorld,
  markEventDead,
  nextRound,
  onItsLastTry,
  runWork,
  worldStepMs,
  type World,
} from './drive'

/**
 * The demo world, built on the clock of the moment it is built, so it
 * always looks recent. The same `now` gives the same world: the same
 * people, records, states, amounts and balances. Only the ids of the
 * records are new each time, and the prices the two filled orders got,
 * which follow the simulated market of their moment. Two builds at
 * different moments therefore differ in Jordan Lee's dollars by what
 * the shares cost.
 *
 * The world is built in four stretches of time, each through the
 * app's own functions and background work:
 *
 *   0. A day before A: Elena Ruiz and Ines Moreau each make a deposit,
 *      and nothing else happens. Its bank statement agrees with the
 *      ledger to the cent. It is 25 hours before A, so the two are on
 *      different days in UTC whatever the hour. Later on, Morgan Diaz
 *      stops background work and forgets it: the one alert that is over.
 *   A. Two days and more before `now`: Elena Ruiz places an order and
 *      Ines Moreau asks for a withdrawal. Nobody asks about the order
 *      again, so by `now` it is past the age at which the broker is
 *      polled, and stuck. The withdrawal's first event dies. The bank
 *      keeps a fee from a deposit of Elena's and books a credit nobody
 *      here knows: the two reconciliation breaks.
 *   B. A day and more before `now`: Elena converts dollars, and nobody
 *      asks the issuer again, so the conversion is stuck too.
 *   C. The minutes before `now`: Jordan Lee's history, and the work the
 *      other made-up customers leave for the ops queues.
 *
 * Two states take hours to reach in production and are set the way the
 * integration tests set them (drive.ts): the outbox's retries running
 * out (onItsLastTry, then the real last attempt parks the transfer),
 * and an event dying after its last attempt (markEventDead).
 *
 * What the world holds is listed in cast.ts, and checked at the end
 * (check.ts): a build that does not come out as planned throws, and the
 * transaction it runs in leaves the old world as it was.
 */

/** The moments the stretches of the world start at. */
export interface WorldTimeline {
  /** Stretch 0: the day on which the bank and the ledger agree. */
  cleanDay: Date
  /** Stretch A: the stuck order and the dead event. */
  longAgo: Date
  /** Stretch B: the stuck conversion. */
  dayAgo: Date
  /** Stretch C: everything else, in rounds of `stepMs`. */
  recent: Date
  /** One round: long enough for every mock to answer. */
  stepMs: number
}

/** Rounds of stretch C after its start. */
const RECENT_ROUNDS = 5

const HOUR = 60 * 60 * 1000

/**
 * When each stretch starts, for a world built at `now`. Stretch C ends
 * a minute before `now`, so nothing in the world is later than the
 * moment it was built.
 */
export function worldTimeline(
  now: Date,
  stepMs: number = worldStepMs()
): WorldTimeline {
  const recent = new Date(now.getTime() - RECENT_ROUNDS * stepMs - 60_000)
  // Placed more than the polling age before every round of C, with a
  // round of A to spare
  const longAgo = new Date(
    recent.getTime() - ORDER_POLLING_MAX_AGE_MS - stepMs - HOUR
  )
  return {
    cleanDay: new Date(longAgo.getTime() - 25 * HOUR),
    longAgo,
    // Submitted more than the polling age before every round of C
    dayAgo: new Date(recent.getTime() - CONVERSION_POLLING_MAX_AGE_MS - HOUR),
    recent,
    stepMs,
  }
}

/** What a build made, for the reset's answer and the tests. */
export interface DemoWorldSummary {
  /** Where the world's clock stopped: a minute before `now`. */
  endedAt: Date
}

const personaId = (key: string) => {
  const persona = personaByKey(key)
  if (!persona) throw new Error(`There is no persona ${key}`)
  return persona.id
}

/** The mock screening provider did not answer, on every attempt. */
const screeningDown = () =>
  new ProviderError({
    code: PROVIDER_ERROR_CODES.timeout,
    retryable: true,
    provider: 'screening',
    message: `The screening provider did not answer within ${SCREENING_PROVIDER_DEADLINE_MS} ms`,
  })

/**
 * Builds the demo world in `tx`, on a database that holds the reference
 * data and the personas and nothing else: Jordan Lee verified, with his
 * two addresses, Dana Ortiz with her approved business, and Sam Patel and the staff as the seed leaves them.
 * Run it in the transaction that emptied the database, or in one of its
 * own on a new demo database.
 */
export function buildDemoWorld(
  tx: Tx,
  input: { now: Date }
): Promise<DemoWorldSummary> {
  const timeline = worldTimeline(input.now)
  return inWorld(tx, timeline.cleanDay, async (world) => {
    const people = await openPeople(world)
    await cleanDay(world, people)
    await forgottenStop(world)

    world.clock.moveTo(timeline.longAgo)
    const wallets = await longAgo(world, people)

    world.clock.moveTo(timeline.dayAgo)
    await dayAgo(world, people)

    world.clock.moveTo(timeline.recent)
    // Told about everything from here on
    await openSink(world)
    await recent(world, people, wallets)
    // The schedule came, and the ledger adds up. Nobody outside is called
    // for a run that never was
    await endScheduledRun(world.db, {
      now: world.clock.now,
      isWatchWell: false,
    })

    if (world.clock.now.getTime() > input.now.getTime()) {
      throw new Error('The demo world ran past the moment it was built at')
    }
    await checkWorld(world.tx, { now: input.now })
    return { endedAt: world.clock.now }
  })
}

type People = Record<WorldCustomerKey | 'jordan' | 'dana', Customer>

/** The made-up customers whose applications wait for a reviewer. */
const UNVERIFIED: readonly WorldCustomerKey[] = ['noor', 'mila']

/** The made-up customers, all but two verified long ago. */
async function openPeople(world: World): Promise<People> {
  const people: Partial<People> = {
    jordan: await customerOf(world, personaId('jordan')),
    dana: await customerOf(world, personaId('dana')),
  }
  for (const person of WORLD_CUSTOMERS) {
    people[person.key] = await openWorldCustomer(
      world,
      person,
      UNVERIFIED.includes(person.key) ? null : world.clock.now
    )
  }
  return people as People
}

/** Stretch 0. Two deposits settle, at the bank and in the ledger. */
async function cleanDay(world: World, people: People) {
  const { elena, ines } = QUEUE_STORIES
  await deposit(world, people.elena, elena.deposit)
  await deposit(world, people.ines, ines.deposit)
  await drainOnly(world)
  await nextRound(world)
}

/**
 * Later in stretch 0, while nothing else is wrong. Morgan Diaz turned the
 * emergency stop on for a piece of work and left it on. After half an hour
 * the app told somebody, Riley Chen took it, Morgan turned the stop off,
 * and it was over.
 *
 * It goes by the timings of the product. Those of the demo are for a
 * visitor who waits, and would tell a stranger story here.
 */
async function forgottenStop(world: World) {
  const { scheduleLateMs } = getRouteRuntime().alertTimings
  const alertTimings = { ...ALERT_TIMINGS, scheduleLateMs }
  const [morgan, riley] = [personaId('morgan'), personaId('riley')]
  const later = (minutes: number) => world.clock.advance(minutes * 60_000)
  const look = async () => {
    const run = await runWatch(world.db, {
      now: world.clock.now,
      workerId: newWorkerId('demo-world'),
      budgetMs: Infinity,
    })
    if (run.status === 'failed') {
      throw new Error('The watch failed while the demo world was built')
    }
  }
  const stop = (value: boolean, note: OutboxSwitchNote) =>
    setSwitch(world.tx, {
      key: OUTBOX_PAUSED_SWITCH,
      value,
      actor: { type: 'operator', id: morgan },
      trigger: 'api',
      note,
    })

  await withRouteRuntime({ alertTimings }, async () => {
    await stop(true, 'PLANNED_WORK')
    later(31)
    await look()
    later(4)
    const [alert] = await world.tx
      .select()
      .from(alerts)
      .where(eq(alerts.check, 'work_stopped'))
    await takeAlert(world.tx, {
      alertId: alert.id,
      expectedVersion: alert.version,
      viewer: { id: riley, permissions: [] },
      auth: getAuthAdapter(),
      requestId: 'demo-world',
      now: world.clock.now,
    })
    later(8)
    await stop(false, 'PLANNED_WORK_DONE')
    later(2)
    await look()
    later(10)
    await look()
  })
}

/**
 * Stretch A. Elena Ruiz places a limit order the market never reaches,
 * and nobody asks the broker about it again. Ines Moreau asks for a
 * withdrawal while screening is down, and its first event dies. Kofi
 * Mensah adds his own wallet, and Mara Lind her account at another
 * provider. Both are past their cool-off by now. The bank keeps 1.00 of
 * a deposit (.18) and books a credit of its own.
 */
async function longAgo(world: World, people: People) {
  const { elena, ines } = QUEUE_STORIES
  const addWallet = (
    customer: Customer,
    wallet: { label: string; address: string },
    heldBy: WalletHolder
  ) =>
    addDestination(world.tx, {
      customerId: customer.id,
      ...wallet,
      details: {
        heldBy,
        // Of a provider that is not on the list
        providerId: null,
        recipient: 'self',
        recipientName: null,
      },
      actor: { type: 'user', id: customer.userId },
      now: world.clock.now,
      // The app's default, whatever this deployment sets
      coolOffHours: 24,
    })
  const kofi = await addWallet(people.kofi, KOFI_WALLET, 'self_hosted')
  const mara = await addWallet(people.mara, MARA_WALLET, 'provider')
  await deposit(world, people.elena, elena.depositWithFee)
  await statementSandbox()?.addLine({
    ...UNKNOWN_CREDIT,
    bookedAt: world.clock.now,
  })
  await drainOnly(world)
  await nextRound(world)

  await buy(world, people.elena, {
    symbol: elena.stuckBuy.symbol,
    quantity: elena.stuckBuy.quantity,
    limitPrice: neverFillingLimit(elena.stuckBuy.symbol),
  })
  const held = await withdraw(world, people.ines, ines.withdrawal, SAVINGS)
  await markEventDead(world, TRANSFER_AGGREGATE, held.id, screeningDown())
  // The order goes to the broker, and then nobody asks about it
  await drainOnly(world)
  return { kofi: kofi.id, mara: mara.id }
}

/** Stretch B. Elena Ruiz converts dollars, and nobody asks the issuer again. */
async function dayAgo(world: World, people: People) {
  await mint(world, people.elena, QUEUE_STORIES.elena.stuckMint)
  await drainOnly(world)
}

/** Stretch C, in rounds: Jordan Lee's history and the ops queues. */
async function recent(
  world: World,
  people: People,
  wallets: { kofi: string; mara: string }
) {
  const { jordan } = people
  const story = JORDAN_STORY
  const { tomas, priya, kofi, mara } = QUEUE_STORIES

  // Round 0. Money comes in, and Noor Haddad asks to be verified. What
  // stretches A and B left is past its polling age, and stays.
  await runWork(world)
  await deposit(world, jordan, story.settledDeposits[0], CHECKING)
  await deposit(world, jordan, story.settledDeposits[1], SAVINGS)
  await deposit(world, jordan, story.returnedDeposit, CHECKING)
  await deposit(world, people.tomas, tomas.deposit)
  await deposit(world, people.priya, priya.lateReturnedDeposit)
  await deposit(world, people.kofi, kofi.deposit)
  await deposit(world, people.mara, mara.deposit)
  await deposit(world, people.dana, DANA_DEPOSIT)
  await sendBusinessApplication(world, people.mila)
  const application = await submitApplication(world.tx, {
    customer: people.noor,
    answers: NOOR_ANSWERS,
    actor: { type: 'user', id: people.noor.userId },
    audit: (entry) =>
      writeAudit(world.tx, {
        ...entry,
        actor: { type: 'user', id: people.noor.userId },
        trigger: 'api',
      }),
    requestId: 'demo-world',
    now: world.clock.now,
  })
  await runWork(world)
  await sendToReviewer(world, people.noor, application.id)

  // Round 1. The deposits have settled, but for the one the bank sent
  // back, the check has sent Noor Haddad to a reviewer, and the checks
  // of Mila Brandt's business have reported. Jordan spends; the others move money for the queues.
  await nextRound(world)
  for (const order of story.filledBuys) {
    await buy(world, jordan, {
      ...order,
      limitPrice: fillingLimit(order.symbol),
    })
  }
  await buy(world, jordan, {
    ...story.openBuy,
    limitPrice: neverFillingLimit(story.openBuy.symbol),
  })
  await mint(world, jordan, story.mint)
  await withdraw(world, jordan, story.settledWithdrawal, SAVINGS)
  const parked = await withdraw(world, jordan, story.parkedWithdrawal, CHECKING)
  await withdraw(world, people.tomas, tomas.heldWithdrawal, SAVINGS)
  await withdraw(world, people.priya, priya.withdrawal, SAVINGS)
  await mint(world, people.kofi, kofi.mint)
  await mint(world, people.mara, mara.mint)
  // Screening clears the payouts, which then wait for their turn. The
  // bank is down for every try of one of them (.17), and by the time
  // its turn comes the outbox has tried it all it will
  await drainOnly(world, [TRANSFER_EVENTS.cleared])
  await onItsLastTry(world, TRANSFER_AGGREGATE, parked.id)
  await runWork(world)

  // Round 2. The orders have filled but the open one, the conversions
  // are confirmed and the withdrawals have left. The bank sends Priya
  // Nair's deposit back after she spent it. Kofi Mensah sends ACUSD to
  // his wallet while the custodian is down (.17), and Mara Lind to a
  // provider the Travel Rule vendor cannot reach.
  await nextRound(world)
  const sent = await send(world, people.kofi, kofi.send, wallets.kofi)
  await send(world, people.mara, mara.send, wallets.mara)
  await drainOnly(world, [TRANSFER_EVENTS.cleared])
  await onItsLastTry(world, TRANSFER_AGGREGATE, sent.id)
  await runWork(world)

  // Round 3. Nothing new: the last answers come in.
  await nextRound(world)

  // Two rounds on, at once. The sink answered the first try of each
  // returned deposit with a 503, and the second try, a minute or so
  // later, gets through. One run of background work for both rounds
  // keeps the reset's round trips down.
  world.clock.advance(2 * world.stepMs)
  await runWork(world)
  await askToFail(world, people.kofi, sent.id)
}

/**
 * Morgan Diaz asked the custodian about Kofi Mensah's parked send, and
 * asks for a second person to mark it failed. Riley Chen can approve it.
 */
async function askToFail(world: World, kofi: Customer, transferId: string) {
  const transfer = await lockTransfer(world.tx, transferId)
  if (!transfer?.parkedFrom) throw new Error('The send of Kofi is not parked')
  await fileApproval(world.tx, {
    ask: {
      action: 'transfer.resolve',
      payload: {
        to: 'failed',
        note: 'CONFIRMED_WITH_PROVIDER',
        kind: transfer.kind,
        parkedFrom: transfer.parkedFrom,
        reason: transfer.failureReason,
        // Its tries ran out on the way to the custodian
        providerMayHave: true,
      },
    },
    subject: {
      id: transfer.id,
      version: transfer.version,
      aboutUserId: kofi.userId,
      money: transfer,
    },
    requestedBy: personaByKey('morgan')!.id,
    now: world.clock.now,
  })
}

/**
 * The webhook endpoint the demo starts with, as Morgan Diaz added it:
 * every event, to the sink inside the app (src/server/demo/webhook-sink.ts).
 * Its secret is made here and kept only in its sealed form, as the
 * sink's copy.
 */
async function openSink(world: World) {
  const id = crypto.randomUUID()
  await world.tx.insert(webhookEndpoints).values({
    id,
    url: DEMO_WEBHOOK_URL,
    eventTypes: [...WEBHOOK_EVENT_TYPES],
    secretBox: sealSecret(newWebhookSecret(), id),
    createdBy: personaByKey('morgan')!.id,
    createdAt: world.clock.now,
  })
}

/** Mila Brandt sends her business application, as the form sends it. */
async function sendBusinessApplication(world: World, mila: Customer) {
  const actor = { type: 'user', id: mila.userId } as const
  await submitBusinessApplication(world.tx, {
    customer: mila,
    details: MILA_BUSINESS,
    applicantName: worldCustomer('mila').name,
    actor,
    audit: (entry) => writeAudit(world.tx, { ...entry, actor, trigger: 'api' }),
    requestId: 'demo-world',
    now: world.clock.now,
  })
}

/**
 * Noor Haddad's part on the identity provider's page: she finishes the
 * check, and it cannot decide. The pick is made on the mock's sandbox,
 * as the page makes it, and the question about it is queued at once.
 */
async function sendToReviewer(
  world: World,
  noor: Customer,
  applicationId: string
) {
  const application = await applicationById(world.tx, applicationId)
  const sandbox = kycSandbox()
  if (!application?.providerReference || !sandbox) {
    throw new Error('Noor Haddad has no identity check to finish')
  }
  const pick = await sandbox.pick(
    application.providerReference,
    'refer',
    world.clock.now
  )
  if (!pick.ok) throw new Error('The identity check took no pick')
  await writeAudit(world.tx, {
    actor: { type: 'user', id: noor.userId },
    trigger: 'api',
    action: 'onboarding.sandbox.outcome_chosen',
    entity: { type: 'kyc_application', id: applicationId },
    after: { outcome: 'refer' },
  })
  await queueCheckNow(world.tx, applicationId, world.clock.now)
  await runWork(world)
}
