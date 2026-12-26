# 0011: Mock providers by default

Status: accepted

## Context

A money product does little by itself. Something outside it checks who
a customer is, screens a transfer, moves dollars to and from a bank,
sends stablecoin to an address, mints and burns it, places an order for
shares and says what a share costs. Each of those is a vendor, with a
contract, a sandbox, credentials and an SDK.

A starter that needs ten vendor accounts before it runs does not get
run. Which vendors to use is also the choice most likely to differ
between two teams that start from this repo, so wiring any one of them
in would be wrong for most readers.

The usual shortcut is a stub: a function that returns "ok" at once. A
product built on stubs has never seen a deposit that is still pending,
a transfer the bank sent back, a call that was retried after a crash,
or a check that waits for a person. Those are the cases the product
exists to handle. They are then met for the first time with real money.

## Decision

Every vendor sits behind a port, and every port has a mock adapter that
is the default. The mock is a small, honest imitation of a vendor, not
a stub.

- **A port per kind of service.** There are twelve kinds: `kyc`, `kyb`,
  `screening`, `rails`, `custody`, `issuer`, `broker`, `marketData`,
  `statements`, `travelRule`, `email` and `alerts`, the one with an adapter
  that is real ([ADR 0022](0022-alerts-go-past-what-they-watch.md)).
  A port is an interface the app owns, in the app's words. Nothing
  outside an adapter knows a vendor exists.
  [docs/providers](../providers/README.md)
- **The mock is the default adapter.** A setting per kind, such as
  `RAILS_PROVIDER`, picks the adapter, and every one defaults to
  `mock`. A fresh clone runs every flow end to end with no account
  anywhere. A name the app does not know stops the boot.
- **A mock keeps state, in a store of its own.** A vendor remembers the
  transfer it accepted. A mock does too, in `mock_provider_records`,
  through `mockStore`. The store does not use the caller's transaction:
  a call to a vendor does not roll back when ours does, so a mock call
  does not either. A handler that fails after its call leaves the
  record behind, and the retry meets it under the same idempotency key
  and gets the first answer. It connects through a small pool of its
  own, two connections to the same database, so a mock never waits
  for a connection that the handler calling it holds.
- **A mock takes time.** Something handed to a mock settles a number of
  seconds later, `MOCK_SETTLE_SECONDS`, 20 by default. The mock works
  that out from when the thing was submitted and the clock it is
  handed. Nothing sleeps. Until then the thing is pending, and the
  ledger, the balances and the interface show it as pending. Tests set
  the delay to zero or move the clock.
- **A mock can be asked for the rare cases.** An amount whose last
  digits match a declared ending triggers a named outcome: a returned
  transfer, a hold, a failed check. Each flow declares its endings in
  one table and prints that table in its docs. Any other amount takes
  the normal path.
- **A mock is deterministic.** The same inputs give the same outcome.
  There is no randomness and no network, so a test can assert on a mock
  and a demo can be repeated.
- **Status is polled, for now.** Nothing calls the app back in this
  phase. A flow stores when it submitted something and when to ask
  again, and its sweeper asks the provider when that time comes
  ([ADR 0007](0007-background-work-on-serverless.md)). Inbound provider
  webhooks arrive in a later milestone. They will be a faster way to
  learn the same answers, and polling stays as the fallback.
- **One shape for a failure.** An adapter throws `ProviderError`, with a
  stable code and whether the call is worth another try. A failure
  nobody recognises is retried, because a flow that is stuck can be
  seen and a flow that gave up too early may have moved money.

### What a real adapter must provide

A real adapter replaces a mock behind the same port. To be a drop-in it
has to keep the promises the mock keeps:

1. **The port, whole.** Every method, with the port's types. No method
   that only the real one has.
2. **Idempotent calls.** It passes the key the app gives it to the
   vendor as the vendor's idempotency key. A repeated call under one
   key must give the first result and must not act twice. The app
   makes that key from the record and the step, with `providerKey`
   (`payout:<transferId>`, `order-submit:<orderId>`), never from the
   outbox event that runs the step. A step can run under more than one
   event, after a requeue or when a parked record resumes, and each run
   must reach the same outside record.
3. **A status that can be asked for.** For everything it submits, a way
   to ask later where it stands, by the reference it returned.
4. **Failures as `ProviderError`.** Every failure of the vendor is
   mapped to a code and to retryable or not. An outage and a timeout
   are retryable. A refusal that will not change is not. Every call
   has a deadline, set where the provider is wired
   (`PROVIDER_DEADLINE_MS` per kind, a few seconds), so a vendor that
   hangs cannot hold a handler's transaction and row lock open.
5. **No secrets in what it returns.** What comes back is stored, logged
   and shown. Credentials stay inside the adapter.
6. **Its credentials in the environment check.** Selected without them,
   the server refuses to boot.
7. **The kind's tests.** The tests a flow runs against the mock run
   against the real adapter too, in the vendor's sandbox.

The mock stays in the repo. It is what development, the tests and a
demo deployment run on.

## Alternatives

- **Wire real vendors and their sandboxes.** The most realistic, and it
  makes the first run a week of sign-ups. A sandbox is also slow, rate
  limited and now and then down, which is a poor base for a test suite.
- **Stubs that answer at once.** A few lines each. The product then
  never shows a pending state or handles a retry until production.
- **Record and replay real responses.** Faithful to one vendor on one
  day. It ties the tests to that vendor, and a recording cannot settle
  twenty seconds later.
- **Mock at the HTTP layer.** It tests an adapter well, and belongs in
  that adapter's own tests. It needs a real adapter to exist first, so
  it cannot be the default.

## Consequences

- The whole product runs on a laptop and in CI with a database and
  nothing else.
- Pending, held, returned and failed states exist from the first flow,
  and each has a test that reaches it on purpose.
- The idempotency of provider calls is exercised on every retry, not
  assumed.
- A mock is code to keep. When a port changes, its mock changes with
  it, and a mock that drifts from how real vendors behave teaches the
  wrong thing. Keep a mock small and boring.
- A demo deployment runs on mocks. Money in it is not money. The
  interface should say so wherever a person could think otherwise.
- The mocks need a second database connection while their caller
  holds one. They take it from a pool of their own, opened on the first
  mock call, so an instance on mocks can open two connections more than
  `DATABASE_POOL_MAX`. On the app's pool, background runs that overlap
  could hold every connection, each waiting for one more for its mock,
  and freeze the instance.
- `mock_provider_records` is a table of the product's database that the
  product does not read. On real adapters it stays empty.
- Polling makes a flow as fast as its sweeper. That is fine against a
  mock that settles in seconds and a tick that a waiting customer
  keeps going, and it is the first thing webhooks will improve.
