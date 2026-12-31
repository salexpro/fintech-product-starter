# 0011: Mock providers by default

Status: accepted

Date: 2026-11-30

## Context

A money product does little by itself. Vendors check who a customer is,
screen a transfer, move dollars, send stablecoin and place orders, each with a
contract, a sandbox and an SDK. A starter that needs ten vendor accounts
before it runs does not get run, and which vendors to use differs between any
two teams.

The usual shortcut is a stub that returns "ok" at once. A product built on
stubs has never seen a deposit that is still pending, a transfer the bank sent
back, or a call retried after a crash. It meets them for the first time with
real money.

## Decision

Every vendor sits behind a port, and every port has a mock adapter that is the
default. The mock is a small imitation of a vendor, not a stub.

- **A port per kind of service,** in the app's words. There are twelve kinds:
  `kyc`, `kyb`, `screening`, `rails`, `custody`, `issuer`, `broker`,
  `marketData`, `statements`, `travelRule`, `email` and `alerts`. Only
  `alerts` has a real adapter ([ADR 0022](0022-alerts-go-past-what-they-watch.md)).
  A setting per kind, such as `RAILS_PROVIDER`, picks the adapter, and an
  unknown name stops the boot.
- **A mock keeps state of its own,** outside the caller's transaction, since a
  call to a vendor does not roll back when ours does. A handler that fails
  after its call leaves the record behind, and the retry gets the first answer
  under the same idempotency key.
- **A mock takes time.** What it is handed settles 20 seconds later
  (`MOCK_SETTLE_SECONDS`) and is pending until then, in the ledger and on
  screen.
- **A mock can be asked for the rare cases.** An amount with a declared ending
  triggers a named outcome, such as a returned transfer or a hold. Each kind
  lists its endings in [its page](../providers/README.md).
- **A mock is deterministic.** No randomness and no network.
- **Status is polled.** Nothing calls the app back yet. A flow stores when to
  ask again, and its sweeper asks
  ([ADR 0007](0007-background-work-on-serverless.md)). Inbound webhooks will
  give the same answers sooner, with polling as the fallback.
- **A failure is a `ProviderError`,** with a stable code and whether to retry.
  An unknown failure is retried: a flow that is stuck can be seen, and one that
  gave up too early may have moved money.

### What a real adapter must provide

1. **The port, whole,** and no method that only the real one has.
2. **Idempotent calls.** It passes the app's key on as the vendor's idempotency
   key, and a repeat must give the first result. The key names the record and
   the step, `payout:<transferId>`, and never the outbox event: a requeue runs
   the step under another event and must reach the same payout.
3. **A status that can be asked for,** by the reference it returned.
4. **Failures mapped** to a code and to retryable or not. An outage and a
   timeout are, a refusal that will not change is not. Every call has a
   deadline (`PROVIDER_DEADLINE_MS`), because the handler holds a transaction
   and a row lock while it waits.
5. **No secrets in what it returns.** That is stored, logged and shown.
6. **Its credentials in the environment check,** so the server refuses to boot
   without them.
7. **The kind's tests,** run against the vendor's sandbox.

## Alternatives

- **Real vendors and their sandboxes.** The most realistic, and the first run
  becomes a week of sign-ups. A sandbox is also slow, rate limited and now and
  then down, a poor base for a test suite.
- **Stubs that answer at once.** A few lines each, and no pending state before
  production.
- **Recorded responses.** Faithful to one vendor on one day. A recording cannot
  settle twenty seconds later.
- **Mocks at the HTTP layer.** They test an adapter well, and need a real
  adapter to exist first.

## Consequences

- The whole product runs on a laptop and in CI with a database and nothing
  else. Pending, held, returned and failed states exist from the first flow.
- A mock is code to keep. One that drifts from how real vendors behave teaches
  the wrong thing, so keep it small and boring.
- Mocks open up to two connections beyond `DATABASE_POOL_MAX`, from a pool of
  their own. On the app's pool, overlapping runs could each hold a connection
  while waiting for one more, and freeze the instance.
- Polling makes a flow only as fast as its sweeper.
