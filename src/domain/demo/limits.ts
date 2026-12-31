import { MIN_CONVERSION_CENTS } from '../conversions/conversion'
import { SHARE_SCALE } from '../money/assets'
import { formatDecimal } from '../money/decimal'
import { formatMoney } from '../money/format'
import { limitsFor } from '../transfers/limits'
import type { TransferAsset, TransferKind } from '../transfers/transfer'

/**
 * The limits the public demo adds on top of the product's own. They
 * hold only in demo mode (src/server/demo/limits.ts asks demoMode()
 * first), and a deployment with demo mode off never reads them.
 *
 * The demo is open to anyone. The caps keep every amount small enough
 * that nobody takes the demo for something to load test, and large
 * enough for the tour. The write budget keeps one visitor, or one
 * script, from filling the shared demo people with records between two
 * nightly resets. Each limit has a constant here, a sentence a person
 * can read, and a problem code of its own.
 */

/** The largest deposit in the demo: five thousand dollars. */
export const DEMO_MAX_DEPOSIT = 5_000_00n

/** The largest withdrawal in the demo, in each asset: two thousand. */
export const DEMO_MAX_WITHDRAWAL = {
  USD: 2_000_00n,
  ACUSD: 2_000_000000n,
} as const

/** The largest order in the demo: 25 shares, in share units. */
export const DEMO_MAX_ORDER_QUANTITY = 25n * 10n ** BigInt(SHARE_SCALE)

/** The largest conversion in the demo: two thousand dollars, in cents. */
export const DEMO_MAX_CONVERSION = 2_000_00n

/**
 * The names a withdrawal address can have in the demo. Anywhere else a
 * customer types the name. In the demo the people are shared by every
 * visitor, so a name one visitor typed would be shown to the next one:
 * the name is a choice from this list instead.
 */
export const DEMO_DESTINATION_LABELS = [
  'My wallet',
  'Savings wallet',
  'Exchange account',
  'Hardware wallet',
  'A friend',
] as const
export type DemoDestinationLabel = (typeof DEMO_DESTINATION_LABELS)[number]

/**
 * The people a visitor of the demo can say receives at an address, for
 * the same reason. Every one is made up.
 */
export const DEMO_RECIPIENT_NAMES = [
  'Nadia Ferro',
  'Oskar Blom',
  'Lena Quist',
] as const

/**
 * The names an API key can have in the demo. Like an address's name, a
 * key's name is shown to every visitor and kept in the audit log, so a
 * visitor picks one instead of typing one.
 */
export const DEMO_API_KEY_NAMES = [
  'Accounting system',
  'Data pipeline',
  'Support tool',
] as const

/**
 * The names a passkey can be given in the demo. A name is kept in the
 * audit log, which every visitor can read as staff, so a visitor picks
 * one. A new passkey starts with the name of its provider, which the
 * server knows from a fixed list too.
 */
export const DEMO_PASSKEY_NAMES = [
  'My laptop',
  'My phone',
  'Password manager',
  'Security key',
] as const

/**
 * The one URL a webhook endpoint can have in the demo. Nothing is sent
 * there or anywhere else outside the app: in demo mode every delivery
 * goes to the sink inside it (src/server/demo/webhook-sink.ts). The
 * address is a made-up one, so a visitor sees what a real one looks
 * like.
 */
export const DEMO_WEBHOOK_URL = 'https://webhook-sink.example.org/demo'

/** A count of requests in a window, as the rate limits take it. */
export interface DemoBudget {
  /** Writes allowed in one window. */
  limit: number
  windowSeconds: number
}

/**
 * How many writes the demo takes in ten minutes, counted on top of each
 * route's own limit. Reads are never counted.
 *
 * Per address: one network, which may be one person or an office that
 * looks at the demo together. The tour is six writes, so sixteen people
 * there can take it in the same ten minutes.
 * Per session: one visitor. Every visitor gets a session of their own,
 * also when several pick the same persona, so one of them cannot spend
 * what the others have.
 * Per person: everyone signed in as one persona together. Far higher,
 * as a backstop that keeps the database from filling up, not a limit a
 * visitor meets.
 *
 * The tour is fewer than ten writes, so none is in its way.
 */
export const DEMO_WRITE_BUDGET = {
  perAddress: { limit: 100, windowSeconds: 600 },
  perSession: { limit: 40, windowSeconds: 600 },
  perPerson: { limit: 1_000, windowSeconds: 600 },
} as const satisfies Record<string, DemoBudget>

/**
 * How many writes one address makes in a UTC day, on top of the budgets
 * above. A hundred in ten minutes, kept up all day, is thousands: enough to
 * fill the queues and Jordan's history for every visitor after. A day
 * of the tour and some trying out is far less.
 */
export const DEMO_DAILY_WRITE_BUDGET = {
  perAddress: { limit: 500, windowSeconds: 24 * 60 * 60 },
} as const satisfies Record<string, DemoBudget>

/** The codes the API answers with when a demo limit refuses a request. */
export const DEMO_LIMIT_CODES = {
  deposit_too_large: 'DEMO_DEPOSIT_TOO_LARGE',
  withdrawal_too_large: 'DEMO_WITHDRAWAL_TOO_LARGE',
  order_too_large: 'DEMO_ORDER_TOO_LARGE',
  conversion_too_large: 'DEMO_CONVERSION_TOO_LARGE',
  label_not_offered: 'DEMO_LABEL_NOT_OFFERED',
  webhook_url_fixed: 'DEMO_WEBHOOK_URL_FIXED',
  person_fixed: 'DEMO_PERSON_FIXED',
  switch_already_on: 'DEMO_SWITCH_ALREADY_ON',
  switch_once_an_hour: 'DEMO_SWITCH_ONCE_AN_HOUR',
  address_rate_limited: 'DEMO_ADDRESS_RATE_LIMITED',
  address_daily_limited: 'DEMO_ADDRESS_DAILY_LIMITED',
  session_rate_limited: 'DEMO_SESSION_RATE_LIMITED',
  user_rate_limited: 'DEMO_USER_RATE_LIMITED',
} as const
export type DemoLimitCode =
  (typeof DEMO_LIMIT_CODES)[keyof typeof DEMO_LIMIT_CODES]

/** A refusal for one field of a request. */
export interface DemoFieldRefusal {
  code: DemoLimitCode
  /** The field of the request body it is about. */
  field: string
  /** A sentence for that field. */
  message: string
}

export type DemoCheck = { ok: true } | ({ ok: false } & DemoFieldRefusal)

const OK: DemoCheck = { ok: true }

const refuse = (refusal: DemoFieldRefusal): DemoCheck => ({
  ok: false,
  ...refusal,
})

/** Whether a deposit of `amount` cents is within the demo's cap. */
export function checkDemoDeposit(amount: bigint): DemoCheck {
  if (amount <= DEMO_MAX_DEPOSIT) return OK
  return refuse({
    code: DEMO_LIMIT_CODES.deposit_too_large,
    field: 'amount',
    message: `In the demo, a deposit is at most ${formatMoney(DEMO_MAX_DEPOSIT, 'USD')}.`,
  })
}

/** Whether a withdrawal of `amount` minor units is within the demo's cap. */
export function checkDemoWithdrawal(
  asset: keyof typeof DEMO_MAX_WITHDRAWAL,
  amount: bigint
): DemoCheck {
  const max = DEMO_MAX_WITHDRAWAL[asset]
  if (amount <= max) return OK
  return refuse({
    code: DEMO_LIMIT_CODES.withdrawal_too_large,
    field: 'amount',
    message: `In the demo, a withdrawal is at most ${formatMoney(max, asset)}.`,
  })
}

/** Whether an order for `quantity` share units is within the demo's cap. */
export function checkDemoOrder(quantity: bigint): DemoCheck {
  if (quantity <= DEMO_MAX_ORDER_QUANTITY) return OK
  const shares = formatDecimal(DEMO_MAX_ORDER_QUANTITY, SHARE_SCALE).replace(
    /\.?0+$/,
    ''
  )
  return refuse({
    code: DEMO_LIMIT_CODES.order_too_large,
    field: 'quantity',
    message: `In the demo, an order is at most ${shares} shares.`,
  })
}

/** Whether a conversion of `cents` is within the demo's cap. */
export function checkDemoConversion(cents: bigint): DemoCheck {
  if (cents <= DEMO_MAX_CONVERSION) return OK
  return refuse({
    code: DEMO_LIMIT_CODES.conversion_too_large,
    field: 'amount',
    message: `In the demo, a conversion is at most ${formatMoney(DEMO_MAX_CONVERSION, 'USD')}.`,
  })
}

/** Whether a name for a withdrawal address is one the demo offers. */
export function checkDemoDestinationLabel(label: string): DemoCheck {
  const offered: readonly string[] = DEMO_DESTINATION_LABELS
  if (offered.includes(label.trim())) return OK
  return refuse({
    code: DEMO_LIMIT_CODES.label_not_offered,
    field: 'label',
    message: `In the demo, choose a name from the list: ${DEMO_DESTINATION_LABELS.join(', ')}.`,
  })
}

/** The same for a whole new address: its name, and who receives there. */
export function checkDemoDestination(input: {
  label: string
  recipientName: string | null
}): DemoCheck {
  const label = checkDemoDestinationLabel(input.label)
  if (!label.ok || input.recipientName === null) return label
  const offered: readonly string[] = DEMO_RECIPIENT_NAMES
  if (offered.includes(input.recipientName.trim())) return OK
  return refuse({
    code: DEMO_LIMIT_CODES.label_not_offered,
    field: 'details.recipientName',
    message: `In the demo, choose a person from the list: ${DEMO_RECIPIENT_NAMES.join(', ')}.`,
  })
}

/** Whether a name for an API key is one the demo offers. */
export function checkDemoApiKeyName(name: string): DemoCheck {
  const offered: readonly string[] = DEMO_API_KEY_NAMES
  if (offered.includes(name.trim())) return OK
  return refuse({
    code: DEMO_LIMIT_CODES.label_not_offered,
    field: 'name',
    message: `In the demo, choose a name from the list: ${DEMO_API_KEY_NAMES.join(', ')}.`,
  })
}

/** Whether a name for a passkey is one the demo offers. */
export function checkDemoPasskeyName(name: string): DemoCheck {
  const offered: readonly string[] = DEMO_PASSKEY_NAMES
  if (offered.includes(name.trim())) return OK
  return refuse({
    code: DEMO_LIMIT_CODES.label_not_offered,
    field: 'name',
    message: `In the demo, choose a name from the list: ${DEMO_PASSKEY_NAMES.join(', ')}.`,
  })
}

/** Whether a webhook URL is the demo's sink. */
export function checkDemoWebhookUrl(url: string): DemoCheck {
  if (url.trim() === DEMO_WEBHOOK_URL) return OK
  return refuse({
    code: DEMO_LIMIT_CODES.webhook_url_fixed,
    field: 'url',
    message: `In the demo, webhooks go to a sink inside the app, at ${DEMO_WEBHOOK_URL}, and nowhere else.`,
  })
}

/** The demo's cap on one transfer of a kind and asset, in minor units. */
export function demoTransferCap(
  kind: TransferKind,
  asset: TransferAsset
): bigint {
  return kind === 'deposit' ? DEMO_MAX_DEPOSIT : DEMO_MAX_WITHDRAWAL[asset]
}

/** What a money form's button shows: whether it is off, and why. */
interface ButtonView<State extends string> {
  state: State
  disabled: boolean
  reason: string | null
}

/**
 * The button of a money form in the demo, off with the cap as its
 * reason when the amount entered is past the demo's cap. The form names
 * the cap in its hint, so the sentence under the button names the same
 * one, never the product's larger limit beside it.
 *
 * `sizeStates` are the states that are about the size of the amount, or
 * come after it. A state before the amount is read, such as loading,
 * keeps its own words.
 */
export function demoCapped<View extends ButtonView<string>>(
  view: View,
  check: DemoCheck,
  sizeStates: readonly View['state'][]
): View {
  if (check.ok || !sizeStates.includes(view.state)) return view
  return { ...view, disabled: true, reason: check.message }
}

/**
 * The hint of a transfer form's amount in the demo, in place of the
 * product's (limitsHint): the product's smallest amount, and the
 * demo's cap as the largest, so a visitor reads the cap before a
 * request meets it. Null when the pair is not offered.
 */
export function demoTransferHint(
  kind: TransferKind,
  asset: TransferAsset
): string | null {
  const limits = limitsFor(kind, asset)
  if (limits === null) return null
  const cap = demoTransferCap(kind, asset)
  const max = cap < limits.max ? cap : limits.max
  return `From ${formatMoney(limits.min, asset)} to ${formatMoney(max, asset)} per ${kind} in the demo.`
}

/** The hint of the order form's shares in the demo. */
export const DEMO_ORDER_HINT = `At most ${formatDecimal(
  DEMO_MAX_ORDER_QUANTITY,
  SHARE_SCALE
).replace(/\.?0+$/, '')} shares per order in the demo.`

/** The hint of the conversion form in the demo, in place of the product's. */
export const DEMO_CONVERSION_HINT = `From ${formatMoney(MIN_CONVERSION_CENTS, 'USD')} to ${formatMoney(DEMO_MAX_CONVERSION, 'USD')} per conversion in the demo.`

/** What a visitor is told when a write budget is spent. */
export const DEMO_BUDGET_COPY = {
  address:
    'This network has made a lot of changes to the demo in the last few minutes. Wait a few minutes and try again.',
  addressDay:
    'This network has made as many changes to the demo as it can in one day. Its day ends at 00:00 UTC.',
  session:
    'This visit has made a lot of changes in the last few minutes. Wait a few minutes and try again.',
  user: 'This demo person has made a great many changes in the last few minutes, across every visitor. Wait a few minutes, or continue as someone else.',
} as const

/**
 * How long a switch of the ops console stays on in the demo: the
 * emergency stop, or the pause of a type of event. A visitor as an ops
 * admin can turn one on and leave, and nothing would settle for anyone
 * until the nightly reset. So the next background run after this long
 * turns it back off, as the system.
 */
export const DEMO_SWITCH_LIFETIME_MS = 10 * 60 * 1000

/** The note on the audit row of a switch the demo turned back off. */
export const DEMO_SWITCH_NOTE = 'DEMO_TIME_LIMIT'

/**
 * How often a switch may be turned on in the demo, any switch, by
 * anyone: once in this long, counted from the moment one was turned on.
 * With the lifetime of a switch, nothing is held back more than
 * DEMO_SWITCH_LIFETIME_MS in any hour, however many visitors try, and
 * whichever switches they use.
 */
export const DEMO_SWITCH_TURN_ON_EVERY_MS = 60 * 60 * 1000

/** What the outbox screen says about the switches in the demo. */
export const DEMO_SWITCH_COPY = `In the demo, a switch turns itself back off after ${DEMO_SWITCH_LIFETIME_MS / 60_000} minutes, and one switch can be turned on each hour, so a visitor cannot stop the work for everyone.`

/** What a visitor is told when the demo refuses to turn a switch on. */
export const DEMO_SWITCH_REFUSAL_COPY = {
  alreadyOn: `This switch is on already. In the demo it turns itself back off ${DEMO_SWITCH_LIFETIME_MS / 60_000} minutes after it was turned on, and it cannot be turned on again while it is on.`,
  onceAnHour:
    'In the demo, one switch can be turned on each hour, by anyone, so that nobody can keep the work stopped for everyone. Try again later.',
} as const
