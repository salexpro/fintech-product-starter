# Providers

The product leans on outside services: something checks a new
customer's identity, something moves money to and from a bank,
something places an order for shares. Which company does each job is
the choice most likely to differ between two teams that start from this
repo.

So the app never talks to a vendor directly. Each kind of service sits
behind a **port**, an interface the app owns. An **adapter** implements
the port for one vendor. Every kind has a **mock** adapter that runs
inside the app, and the mock is the default. A fresh clone runs every
flow end to end with no account anywhere.

Why it is built this way is in
[ADR 0011](../adr/0011-mock-providers-by-default.md).

- The kinds: `src/domain/providers/kinds.ts`
- Their adapters and settings: `src/server/providers/kinds.ts`
- The wiring: `src/server/providers/registry.ts`
- Errors: `src/server/providers/errors.ts`
- Helpers for mocks: `src/server/providers/mock`

## The kinds

| Kind         | What it does                                  | Setting                |
| ------------ | --------------------------------------------- | ---------------------- |
| `kyc`        | Identity checks on a new customer             | `KYC_PROVIDER`         |
| `kyb`        | Checks of a business and its people           | `KYB_PROVIDER`         |
| `screening`  | Sanctions and risk screening of a transfer    | `SCREENING_PROVIDER`   |
| `rails`      | Bank transfers in and out                     | `RAILS_PROVIDER`       |
| `custody`    | Sending stablecoin to an address on chain     | `CUSTODY_PROVIDER`     |
| `issuer`     | Minting and burning the stablecoin            | `ISSUER_PROVIDER`      |
| `broker`     | Placing orders for shares                     | `BROKER_PROVIDER`      |
| `marketData` | Prices for the instruments                    | `MARKET_DATA_PROVIDER` |
| `travelRule` | Messages to the provider that receives a send | `TRAVEL_RULE_PROVIDER` |
| `statements` | Statements of the platform's bank account     | `STATEMENTS_PROVIDER`  |
| `alerts`     | Telling somebody when money stops moving      | `ALERTS_PROVIDER`      |
| `email`      | Mail to a person who has an account           | `EMAIL_PROVIDER`       |

`alerts` is the one kind with an adapter that is real, `webhook`
([why](alerts.md)). Every other has only its mock. For
[`email`](email.md) the page has a whole adapter to copy.

Each setting names the adapter to use and defaults to `mock`. The
environment check reads the allowed names from `PROVIDER_ADAPTERS` in
`kinds.ts`. A name that is not listed stops the server at boot, with the
name of the variable in the message. It never gets as far as a request.

## How a kind is wired

Three small files in a folder of its own, for example
`src/server/providers/kyc`.

**The port** says what the app needs, in the app's words. It knows
nothing about any vendor.

```ts
// port.ts
export interface KycPort {
  startCheck(input: {
    customerId: string
    key: string
  }): Promise<{ ref: string }>
  statusOf(ref: string, now: Date): Promise<'pending' | 'passed' | 'failed'>
}
```

**The mock** implements it with no network and no randomness.

```ts
// mock.ts
export function createMockKyc(): KycPort { ... }
```

**The handle** ties the two together.

```ts
// index.ts
import { defineProvider } from '../registry'

export const kycProvider = defineProvider<'kyc', KycPort>('kyc', {
  mock: () => createMockKyc(),
})
```

Callers ask the handle for the adapter and call the port:

```ts
const { ref } = await kycProvider.get().startCheck({ customerId, key })
```

What `defineProvider` gives you:

- **One factory per adapter name.** The names come from
  `PROVIDER_ADAPTERS`. TypeScript refuses a call that leaves one out,
  and the function refuses one that adds a name the table does not list.
- **Lazy construction.** The adapter is built the first time `get()` is
  called, and kept. Importing a provider opens no connection and reads
  no credential, so the build and the tests load it freely.
- **Selection from the checked environment.** `get()` reads the kind's
  setting through `serverEnv()`.
- **A way in for tests.** `handle.override(adapter)` puts another
  adapter in place, and `handle.override(undefined)` takes it out.

Name the port in the call, as in `defineProvider<'kyc', KycPort>`. Left
to inference, the handle would have the type of the mock, and callers
could reach into it.

## Where a provider is called

Mostly from background work. A handler runs inside the transaction of
its write, and a slow or failing vendor would then hold that
transaction and fail the customer's request (see
[the API guide](../api.md) and [ADR 0006](../adr/0006-postgres-outbox.md)).
So a call that makes a provider act on money or on an identity check is
made from background work:

- **An outbox handler** makes the first call, such as "submit this
  transfer". The call must be idempotent, because a crash after the
  call and before the commit means the event is handled again. See
  [the idempotency key](#the-idempotency-key-of-a-call).
- **A sweeper** asks for the status afterwards, until the thing is
  final. See [ADR 0007](../adr/0007-background-work-on-serverless.md).

Two calls are made inside a request, each within its
[deadline](#the-deadline):

- **Market data**, for the prices the trade screen shows and for the
  price an order is placed at, which sets how much it locks
  (`src/server/orders/quotes.ts`, `src/server/orders/place.ts`). It only
  reads. When it fails or is late, the order is refused as having no
  price, and nothing is written.
- **Ending a stuck order at the broker**, from the ops console. An
  admin asks the broker to cancel inside the route's transaction, and
  the order takes in the broker's answer then and there
  (`src/server/orders/ops-cancel.ts`). The call carries the order's own
  key, the one background work uses for a cancel, so asking twice is
  one cancel.

### The idempotency key of a call

Every call that makes a provider act carries an idempotency key, and
the key names the record and the step, never the event that ran it:

```ts
import { providerKey } from '~server/providers'

providerKey('payout', transferId) // payout:<transferId>
providerKey('deposit', transferId) // deposit:<transferId>
providerKey('order-submit', orderId) // order-submit:<orderId>
providerKey('order-cancel', orderId) // order-cancel:<orderId>
providerKey('mint', conversionId) // mint:<conversionId>
providerKey('burn', conversionId) // burn:<conversionId>
providerKey('kyc-session', applicationId, String(submission))
```

A step can run under more than one event. The outbox retries an event,
a sweeper or a person requeues one, and a parked record resumes under a
fresh event. Every one of those runs must reach the same outside
record. A key taken from the event id changes with the event, and the
provider then pays out, places an order or mints a second time.

A step that may rightly happen again for the same record, such as a
new identity check after the person sends their answers again, adds
what tells the two apart as one more id. A test per flow re-runs a step
under a different event id and checks that the provider acted once.

**This phase polls.** Nothing calls the app back. A flow stores when it
submitted something and a `next_attempt_at`, and its sweeper asks the
provider again when that time comes. Inbound provider webhooks arrive
in a later milestone. They will be a faster way to learn the same
answers, and the polling stays as the fallback.

## Errors

An adapter throws `ProviderError` for a call that failed, whatever the
vendor's own error looks like:

```ts
throw new ProviderError({
  code: PROVIDER_ERROR_CODES.rejected,
  retryable: false,
  provider: 'rails',
  message: 'The bank returned the transfer',
})
```

- `retryable` says whether the same call can succeed later. True for an
  outage or a timeout. False for an answer that will not change.
- `code` is stable and in upper snake case, so it can be stored as the
  reason of a state transition. Use one of `PROVIDER_ERROR_CODES`, or a
  code of the adapter's own for an outcome a flow has to tell apart.
- `message` is for the log and the operator. It is never shown to a
  customer.

`classifyProviderError(error)` sorts anything that was thrown into a
`code`, a `retryable` flag and a short message. A network error and a
timeout are retried. So is anything it does not recognise, under the
code `PROVIDER_UNKNOWN`: a flow that keeps trying ends up stuck where an
operator can see it, and a flow that gives up on a failure it did not
understand may undo a transfer the vendor went on to make.

### The deadline

Every call to a provider has a deadline, set in one place. `get()` on a
provider handle returns the port with `withDeadline` around each method
that returns a promise, for the time in `PROVIDER_DEADLINE_MS` of the
kind (`src/domain/providers/kinds.ts`): 5 seconds, and 3 for market
data. Past it the caller gets a retryable `PROVIDER_TIMEOUT`, and an
answer that comes later is let go. A flow does not add its own. An
adapter that can cancel its request should take the signal where the
port offers one, as screening does. Handlers call providers inside the
transaction that holds the record's lock, so a vendor that hangs must
not hold it open. The call may have reached the vendor all the same, so
the retry sends the same idempotency key.

In a handler or a sweeper:

- For a failure worth another attempt, throw. The outbox retries with a
  growing wait and marks the event dead after the last attempt.
- For one that is final, move the record to its failed state with the
  code as the reason, and return.

## Mocks

A mock is a real implementation of the port with made-up behaviour. It
is deterministic: the same inputs give the same outcome, so a test can
assert on it and a demo can be repeated.

### Time

A real bank or chain takes a while. A mock says "this settles N seconds
after it was submitted" and works the answer out from two times, with
no sleep and no timer:

```ts
import { mockSettlementAt } from '~server/providers/mock'

const { settled, settlesAt, remainingMs } = mockSettlementAt(submittedAt, now)
```

`submittedAt` is what the flow stored. `now` is the clock the caller
passes in, which a test controls. The delay is `MOCK_SETTLE_SECONDS`,
20 by default so that a pending state can be seen in the demo. Set it
to 0 to settle at once.

### Magic amounts

To see a path that a real provider takes only now and then, a mock
looks at the amount. A flow declares which endings trigger which
outcome:

```ts
import { defineMagicAmounts } from '~server/providers/mock'

export const depositOutcomes = defineMagicAmounts([
  {
    endsWith: '13',
    outcome: 'returned',
    description: 'The bank returns the transfer before it settles',
  },
  {
    endsWith: '66',
    outcome: 'held',
    description: 'Screening holds the transfer for review',
  },
])

depositOutcomes.outcomeOf(amount) // 'returned', 'held' or null
```

- The digits are of the amount in minor units. For dollars, `13` is an
  amount that ends in 13 cents. For an asset with six decimals, pick
  digits a person can type, such as `130000` for an amount that ends
  in .13.
- An amount matches at most one rule. A table where one ending is the
  tail of another is refused when it is declared.
- `toMarkdown()` prints the table, so each flow documents its edge
  cases from the same object the mock reads.

### State

A real vendor keeps what it was handed on its own side: the transfer it
accepted, the check it started. A mock has no side of its own, so it
keeps it in one table that every mock shares, `mock_provider_records`,
through a store:

```ts
import { mockStore } from '~server/providers/mock'

const transfers = mockStore<MockTransfer>('rails')

const record = await transfers.create({
  reference: `mock_tr_${crypto.randomUUID()}`,
  idempotencyKey: input.key,
  data: { amount: '120.50', submittedAt: now.toISOString() },
})
const found = await transfers.get(record.reference)
await transfers.update(record.reference, { status: 'settled' })
```

- **A check and a change are one step.** `updateIf(reference, expected,
patch)` changes the record only while each field in `expected` still
  has that value, and answers null when it does not. Use it wherever a
  mock decides once, such as "the first pick stands": of two calls at
  the same moment exactly one gets the record back.

  ```ts
  const picked = await checks.updateIf(
    record.reference,
    { status: 'open' },
    { status: 'picked', pick }
  )
  if (!picked) return 'already decided'
  ```

  `update` changes the record whatever it holds, so a `get` followed by
  an `update` lets both of two callers through.

- **A repeated call gets the first answer.** `create` with an
  `idempotencyKey` that was seen before stores nothing. It returns the
  first record as it is now, with `replayed: true`. That is how a
  vendor answers a call it has already taken.
- **It does not roll back with your transaction.** A call to a vendor
  is a side effect outside the database. The store writes outside your
  transaction and commits at once, so a handler that fails after its
  mock call leaves the record behind, and the retry meets it under the
  same key. A real adapter has to survive that path, and the mocks walk
  it on every run.
- **It connects through a pool of its own.** A mock call inside a
  transaction needs one more connection while the first is held. It
  takes it from the mock providers' pool (`getMockProviderDb` in
  `src/server/db/client.ts`): two connections to the same database,
  opened on the first mock call. On the app's pool, background runs
  that overlap could hold every connection and wait for one more, and
  the instance would freeze. On its own pool a mock's statement never
  waits behind them. A deployment on real adapters never opens it.
- **The data is plain JSON.** An amount is a decimal string and a time
  is an ISO string. Anything else is refused.
- **In a test** the store reaches the database the route runtime points
  at: its `mockProviderDb` when the test sets one, else its `db`. Set it
  with `setRouteRuntime`, or pass `mockStore(kind, { db: () => t.db })`.
  A test of how runs and mocks share connections sets both, each on a
  pool of its own.

A mock does not add a table of its own. The table is only for mocks:
nothing of the product reads it, and a deployment on real adapters
leaves it empty.

## Adding a real adapter

Say the kind is `rails` and the adapter is called `acmebank`.

1. Add the name to the kind in `PROVIDER_ADAPTERS`
   (`src/server/providers/kinds.ts`): `rails: ['mock', 'acmebank']`.
   The setting `RAILS_PROVIDER` now accepts it.
2. Write the adapter in the kind's folder. It implements the port and
   nothing else, and it is the only file that imports the vendor's SDK.
   Map every failure to a `ProviderError`.
3. Add its factory to the `defineProvider` call. TypeScript asks for it
   as soon as step 1 is done.
4. Add the adapter's credentials to the environment schema in
   `src/server/env.ts`, with a check that refuses to boot when the
   adapter is selected and a credential is missing.
5. Run the kind's tests against the new adapter. A contract test suite
   that every adapter of a kind has to pass, as the auth adapters have,
   is the way to keep them in step.
6. Set `RAILS_PROVIDER=acmebank` in the environment that should use it.

The mock stays. It is what development, the tests and a demo
deployment run on.
