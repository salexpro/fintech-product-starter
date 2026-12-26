import 'server-only'

import { eq } from 'drizzle-orm'

import { ALERT_TIMINGS } from '~domain/alerts/timings'
import { CONVERSION_POLLING_MAX_AGE_MS } from '~domain/conversions/conversion'
import { DEMO_WEBHOOK_URL } from '~domain/demo/limits'
import {
  personaByKey,
  type Persona,
  type PersonaKey,
} from '~domain/demo/personas'
import { WEBHOOK_EVENT_TYPES } from '~domain/integrations/webhooks'
import { ORDER_POLLING_MAX_AGE_MS } from '~domain/orders/limits'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import type { OutboxSwitchNote } from '~domain/outbox/ops-gate'
import { DAY_MS, utcDayStart } from '~domain/reconciliation/statement'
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
import { freezeAccount } from '~server/customers/freeze'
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
  addressOf,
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
  JORDAN_STORY,
  KOFI_WALLET,
  MARA_WALLET,
  MILA_BUSINESS,
  neverFillingLimit,
  NOOR_ANSWERS,
  QUEUE_STORIES,
  STRANGER_WALLET,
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
import { lastAfternoonActs, PAST_DAYS, pastActs, type DatedAct } from './past'
import { writeActs, writeStatements } from './written'

/**
 * The demo world, built on the clock of the moment it is built, so it
 * always looks recent. The same `now` gives the same world: the same
 * people, records, states, amounts and balances. Only the ids of the
 * records are new each time, and the prices the orders got, which follow
 * the simulated market of their moment. Two builds at different moments
 * therefore differ in what the shares cost, and in the dollars that left.
 *
 * It has a past, and a few last days.
 *
 * **The past** is thirteen weeks, most of them of three customers: Jordan
 * Lee, Elena Ruiz and Ines Moreau (past.ts). It is written and not played
 * (written.ts), because playing it takes longer than a reset may.
 *
 * **The last days** are played, in four stretches of time, each through
 * the app's own functions and background work:
 *
 *   0. The day before A: Elena Ruiz and Ines Moreau each make a deposit,
 *      and nothing else happens. Its bank statement agrees with the
 *      ledger to the cent. Later on, Morgan Diaz stops background work
 *      and forgets it: the one alert that is over.
 *   A. Two days and more before `now`: Elena Ruiz places an order and
 *      Ines Moreau asks for a withdrawal. Nobody asks about the order
 *      again, so by `now` it is past the age at which the broker is
 *      polled, and stuck. The withdrawal's first event dies. The bank
 *      keeps a fee from a deposit of Elena's and books a credit nobody
 *      here knows: the two reconciliation breaks. A stranger is in the
 *      account of Casey Wells, and saves an address.
 *   B. A day and more before `now`: Elena converts dollars, and nobody
 *      asks the issuer again, so the conversion is stuck too.
 *   C. The half hour before `now`: what is still open, for Jordan Lee and
 *      in the ops queues. The stranger sends ACUSD to that address, and
 *      Riley Chen freezes the account before the second send has left.
 *
 * What Jordan did on the afternoon between B and C is over by then, and is
 * written as the past is.
 *
 * Two states take hours to reach in production and are set the way the
 * integration tests set them (drive.ts): the outbox's retries running
 * out (onItsLastTry, then the real last attempt parks the transfer),
 * and an event dying after its last attempt (markEventDead).
 *
 * What the world holds is listed in cast.ts and past.ts, and checked at
 * the end (check.ts): a build that does not come out as planned throws,
 * and the transaction it runs in leaves the old world as it was.
 */

/** The moments the stretches of the world start at. */
export interface WorldTimeline {
  /** When the first people got their accounts, before anything happened. */
  opened: Date
  /** The Friday the past ends on, at midnight UTC. Its days count back from it. */
  lastFriday: Date
  /** Stretch 0: the day on which the bank and the ledger agree. */
  cleanDay: Date
  /** Stretch A: the stuck order and the dead event. */
  longAgo: Date
  /** Stretch B: the stuck conversion. */
  dayAgo: Date
  /** Jordan's last afternoon. */
  afternoon: Date
  /** Stretch C: everything that is still open, in rounds of `roundMs`. */
  recent: Date
  /** The shortest round: long enough for every mock to answer. */
  stepMs: number
  /** One round of stretch C. */
  roundMs: number
}

/** Rounds of stretch C after its start. */
const RECENT_ROUNDS = 2

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

/** Time for what people do in stretch C, one thing after the other. */
const RECENT_ACTS_MS = 4 * MINUTE

/** The last moment before `before` at which it was `hour`:`minute` UTC. */
export function lastAt(hour: number, minute: number, before: Date): Date {
  const at = utcDayStart(before).getTime() + hour * HOUR + minute * MINUTE
  return new Date(at < before.getTime() ? at : at - DAY_MS)
}

/** Midnight at the start of the last Friday before the day of `day`. */
function fridayBefore(day: Date): Date {
  const midnight = utcDayStart(day)
  const FRIDAY = 5
  const days = (midnight.getUTCDay() - FRIDAY + 7) % 7 || 7
  return new Date(midnight.getTime() - days * DAY_MS)
}

/**
 * When each stretch starts, for a world built at `now`. Stretch C ends
 * a minute before `now`, so nothing in the world is later than the
 * moment it was built. The days before it have the hours people keep,
 * whatever the hour of the build.
 */
export function worldTimeline(
  now: Date,
  stepMs: number = worldStepMs()
): WorldTimeline {
  const roundMs = Math.max(stepMs, 8 * MINUTE)
  const recent = new Date(
    now.getTime() - RECENT_ROUNDS * roundMs - RECENT_ACTS_MS - MINUTE
  )
  /** The last moment that is `ms` before stretch C, and before `next`. */
  const before = (ms: number, next = recent) =>
    new Date(Math.min(recent.getTime() - ms, next.getTime()))

  // Three hours and a bit, and everything that follows from them
  const afternoon = lastAt(16, 2, before(6 * HOUR))
  // Submitted more than the polling age before every round of C
  const dayAgo = lastAt(
    18,
    24,
    before(CONVERSION_POLLING_MAX_AGE_MS + HOUR, afternoon)
  )
  // Placed more than the polling age before them, a round after A starts
  const longAgo = lastAt(
    16,
    38,
    new Date(before(ORDER_POLLING_MAX_AGE_MS + HOUR, dayAgo).getTime() - stepMs)
  )
  const cleanDay = lastAt(15, 12, utcDayStart(longAgo))
  const lastFriday = fridayBefore(cleanDay)
  return {
    // One account a day, and then the past begins
    opened: new Date(
      lastFriday.getTime() - (PAST_DAYS + 9) * DAY_MS + 13 * HOUR + 20 * MINUTE
    ),
    lastFriday,
    cleanDay,
    longAgo,
    dayAgo,
    afternoon,
    recent,
    stepMs,
    roundMs,
  }
}

/** What a build made, for the reset's answer and the tests. */
export interface DemoWorldSummary {
  /** Where the world's clock stopped: a minute or two before `now`. */
  endedAt: Date
}

function persona(key: PersonaKey): Persona {
  const found = personaByKey(key)
  if (!found) throw new Error(`There is no persona ${key}`)
  return found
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
 * data and the personas and nothing else: Jordan Lee verified and with two
 * addresses, Dana Ortiz with an approved business, and Sam Patel and the
 * staff as the seed leaves them.
 * Run it in the transaction that emptied the database, or in one of its
 * own on a new demo database.
 */
export function buildDemoWorld(
  tx: Tx,
  input: { now: Date }
): Promise<DemoWorldSummary> {
  const timeline = worldTimeline(input.now)
  return inWorld(tx, timeline.opened, async (world) => {
    const people = await openPeople(world)
    const wallet = await addressOf(world, people.jordan, 'Demo wallet')
    const write = (acts: readonly DatedAct[]) =>
      writeActs(world, { acts, people, wallet })
    await write(pastActs(timeline.lastFriday))
    await writeStatements(world, timeline.cleanDay)

    world.clock.moveTo(timeline.cleanDay)
    await cleanDay(world, people)
    await forgottenStop(world)

    world.clock.moveTo(timeline.longAgo)
    const wallets = await longAgo(world, people)

    world.clock.moveTo(timeline.dayAgo)
    await dayAgo(world, people)

    world.clock.moveTo(timeline.recent)
    await write(lastAfternoonActs(timeline.afternoon))
    // Told about everything from here on
    await openSink(world)
    await recent(world, people, wallets, timeline.roundMs)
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

/** The made-up customers who are new, and ask to be verified in stretch C. */
const NEW_PEOPLE = ['noor', 'mila'] as const

/** Everybody else who has a customer record and does something. */
type PersonKey =
  | Exclude<WorldCustomerKey, (typeof NEW_PEOPLE)[number]>
  | 'jordan'
  | 'dana'
  | 'casey'
type People = Record<PersonKey, Customer>

/** The customers who were here before, one account a day. */
async function openPeople(world: World): Promise<People> {
  const people: Partial<People> = {
    jordan: await customerOf(world, persona('jordan').id),
    dana: await customerOf(world, persona('dana').id),
    casey: await customerOf(world, persona('casey').id),
  }
  for (const person of WORLD_CUSTOMERS) {
    if ((NEW_PEOPLE as readonly string[]).includes(person.key)) continue
    world.clock.advance(DAY_MS + 37 * MINUTE)
    people[person.key as PersonKey] = await openWorldCustomer(world, person)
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
  const [morgan, riley] = [persona('morgan').id, persona('riley').id]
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
 * Mensah adds a wallet, Mara Lind an account at another provider,
 * and a stranger one in the account of Casey Wells. All are past their
 * cool-off by now. The bank keeps 1.00 of a deposit (.18) and books a
 * credit of its own.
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
  const stranger = await addWallet(people.casey, STRANGER_WALLET, 'self_hosted')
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
  return { kofi: kofi.id, mara: mara.id, stranger: stranger.id }
}

/** Stretch B. Elena Ruiz converts dollars, and nobody asks the issuer again. */
async function dayAgo(world: World, people: People) {
  await mint(world, people.elena, QUEUE_STORIES.elena.stuckMint)
  await drainOnly(world)
}

/** Stretch C, in rounds: what is still open, for Jordan Lee and in the ops queues. */
async function recent(
  world: World,
  people: People,
  wallets: { kofi: string; mara: string; stranger: string },
  roundMs: number
) {
  const { jordan } = people
  const story = JORDAN_STORY
  const { tomas, priya, kofi, mara, casey } = QUEUE_STORIES

  // Round 0. Jordan and Priya Nair ask for money from their banks, and
  // Noor Haddad and Mila Brandt sign up and ask to be verified. What
  // stretches A and B left is past its polling age, and stays.
  await deposit(world, jordan, story.returnedDeposit, CHECKING)
  await deposit(world, people.priya, priya.lateReturnedDeposit)
  await sendBusinessApplication(world)
  const { noor, applicationId } = await sendIdentityApplication(world)
  await runWork(world)
  await sendToReviewer(world, noor, applicationId)

  // Round 1. The bank sent Jordan's deposit back and Priya's has settled,
  // the check has sent Noor Haddad to a reviewer, and the checks of Mila
  // Brandt's business have reported. Jordan places an order that waits,
  // Priya spends what came in, and screening holds what Tomas Varga takes
  // out. The stranger sends the first ACUSD out of Casey Wells's account.
  await nextRound(world, roundMs)
  await buy(world, jordan, {
    ...story.openBuy,
    limitPrice: neverFillingLimit(story.openBuy.symbol),
  })
  const parked = await withdraw(world, jordan, story.parkedWithdrawal, CHECKING)
  await withdraw(world, people.tomas, tomas.heldWithdrawal, SAVINGS)
  await withdraw(world, people.priya, priya.withdrawal, SAVINGS)
  await send(world, people.casey, casey.gone, wallets.stranger)
  // Screening clears the payouts, which then wait for their turn. The
  // bank is down for every try of one of them (.17), and by the time
  // its turn comes the outbox has tried it all it will
  await drainOnly(world, [TRANSFER_EVENTS.cleared])
  await onItsLastTry(world, TRANSFER_AGGREGATE, parked.id)
  await runWork(world)

  // Round 2. Priya's withdrawal has left. The bank sends the deposit back
  // after it was spent, and the sink takes the
  // returned deposit's webhook, whose first try it answered with a 503.
  // Kofi Mensah sends ACUSD to a wallet while the custodian is down
  // (.17), and Mara Lind to a provider the Travel Rule vendor cannot
  // reach. The stranger sends more, Casey Wells calls, and Riley Chen
  // freezes the account: what has not left stops at its hand-over.
  await nextRound(world, roundMs)
  const sent = await send(world, people.kofi, kofi.send, wallets.kofi)
  await send(world, people.mara, mara.send, wallets.mara)
  await send(world, people.casey, casey.stopped, wallets.stranger)
  await drainOnly(world, [TRANSFER_EVENTS.cleared])
  await onItsLastTry(world, TRANSFER_AGGREGATE, sent.id)
  await freezeCasey(world, people.casey)
  await runWork(world)
  await askToFail(world, people.kofi, sent.id)
}

/** Riley Chen freezes the account of Casey Wells, who called. */
async function freezeCasey(world: World, casey: Customer) {
  await freezeAccount(world.tx, {
    customerId: casey.id,
    reason: 'TAKEOVER_REPORTED',
    actor: { type: 'operator', id: persona('riley').id },
    auth: getAuthAdapter(),
    requestId: 'demo-world',
  })
  world.clock.pause()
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
    requestedBy: persona('morgan').id,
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
    createdBy: persona('morgan').id,
    createdAt: world.clock.now,
  })
}

/** Mila Brandt signs up and applies for a business. */
async function sendBusinessApplication(world: World) {
  const person = worldCustomer('mila')
  const mila = await openWorldCustomer(world, person, { isVerified: false })
  const actor = { type: 'user', id: mila.userId } as const
  await submitBusinessApplication(world.tx, {
    customer: mila,
    details: MILA_BUSINESS,
    applicantName: person.name,
    actor,
    audit: (entry) => writeAudit(world.tx, { ...entry, actor, trigger: 'api' }),
    requestId: 'demo-world',
    now: world.clock.now,
  })
  world.clock.pause()
}

/** Noor Haddad signs up and sends the answers to be verified. */
async function sendIdentityApplication(world: World) {
  const person = worldCustomer('noor')
  const noor = await openWorldCustomer(world, person, { isVerified: false })
  const actor = { type: 'user', id: noor.userId } as const
  const { id: applicationId } = await submitApplication(world.tx, {
    customer: noor,
    answers: NOOR_ANSWERS,
    actor,
    audit: (entry) => writeAudit(world.tx, { ...entry, actor, trigger: 'api' }),
    requestId: 'demo-world',
    now: world.clock.now,
  })
  world.clock.pause()
  return { noor, applicationId }
}

/**
 * Noor Haddad's part on the identity provider's page: finishing the
 * check, which cannot decide. The pick is made on the mock's sandbox,
 * as the page makes it, and the question about it is queued for the next
 * run.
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
}
