# Providers

Every outside service sits behind a port, an interface in the app's own words.
Each kind has a mock that runs inside the app and is the default, so a clone runs
every flow with no vendor account ([ADR 0011](../adr/0011-mock-providers-by-default.md)).

| Kind                           | What it does                                   | Setting                |
| ------------------------------ | ---------------------------------------------- | ---------------------- |
| [`kyc`](kyc.md)                | Identity checks on a customer                  | `KYC_PROVIDER`         |
| [`kyb`](kyb.md)                | Checks of a business and its owners            | `KYB_PROVIDER`         |
| [`screening`](screening.md)    | Sanctions and risk screening of a transfer     | `SCREENING_PROVIDER`   |
| [`rails`](rails.md)            | Bank transfers in and out                      | `RAILS_PROVIDER`       |
| [`custody`](custody.md)        | Sending ACUSD on chain                         | `CUSTODY_PROVIDER`     |
| [`issuer`](issuer.md)          | Minting and burning ACUSD                      | `ISSUER_PROVIDER`      |
| [`broker`](broker.md)          | Share orders                                   | `BROKER_PROVIDER`      |
| [`marketData`](market-data.md) | Share prices                                   | `MARKET_DATA_PROVIDER` |
| [`travelRule`](travel-rule.md) | Travel Rule messages to the receiving provider | `TRAVEL_RULE_PROVIDER` |
| [`statements`](statements.md)  | Statements of the platform's bank account      | `STATEMENTS_PROVIDER`  |
| [`alerts`](alerts.md)          | Telling your team that money stopped moving    | `ALERTS_PROVIDER`      |
| [`email`](email.md)            | Mail to customers                              | `EMAIL_PROVIDER`       |

Only `alerts` has a real adapter today. A setting that names an adapter the app
does not know stops the boot.

## Adding a real adapter

Say `acmebank`, for `rails`:

1. Add the name in `src/server/providers/kinds.ts`: `rails: ['mock', 'acmebank']`.
2. Write the adapter next to the mock. It implements the port, and it is the only
   file that imports the vendor's SDK.
3. Add its factory to `defineProvider` in the kind's `index.ts`. TypeScript asks
   for it after step 1.
4. Put its credentials in `src/server/env.ts`, with a check that refuses to boot
   when the adapter is selected and one is missing.
5. Run the flow's tests against it, in the vendor's sandbox.
6. Set `RAILS_PROVIDER=acmebank`. The mock stays for development and the tests.

Four things decide whether it is safe with real money:

- **Pass `key` on as the vendor's idempotency key.** The app calls again after a
  crash, a timeout or a requeue, and counts on the first answer. If the vendor
  has no such key, look up what you already sent before you send.
- **When in doubt, retryable.** A transfer that keeps being retried ends up parked,
  where staff see it. One given up too early is refunded, and the bank may still
  pay it.
- **Never guess a final status.** "Settled" and "confirmed" release money.
- **No secrets and no personal data in errors.** They end up in logs, and in tables
  that nobody can edit.

Then read the kind's own page. Each has its traps.

## Where a provider is called

From background work: an outbox handler makes the first call, and a sweeper asks
for the status until it is final. A call from a route would hold the customer's
request and its transaction open for as long as the vendor takes. The exceptions
are market data, the list of Travel Rule providers on the address form, and an
admin who ends a stuck order at the broker.

**Nothing calls the app back yet.** Every status is polled, so while nobody uses the
app a flow is only as fast as [the tick](../deploy.md#the-tick-has-to-keep-its-times). If you add vendor
webhooks, keep the polling as the fallback.

### The idempotency key of a call

`providerKey('payout', transferId)` makes `payout:<transferId>`: the step and the
record, never the outbox event. One step can run under several events, after a
retry, a requeue or a resume. With the event's id in the key, each would pay out
again. When a step may rightly happen twice, as a second identity check does, add
what tells the two apart, such as the submission number.

## Errors

An adapter throws `ProviderError` with a `code`, stored as a reason, and
`retryable`. The `message` is for the log, never for a customer. Anything else that
is thrown counts as retryable, under `PROVIDER_UNKNOWN`.

In a handler, throw what is worth another try: the outbox backs off, and after the
last attempt marks the event dead for staff. For a final failure, move the record
to its failed state and return.

### The deadline

Every call has one, from `PROVIDER_DEADLINE_MS`: 5 seconds, with 3 for market
data, 6 for alerts and 10 for statements. Handlers call with the record locked,
so a vendor that hangs would lock the customer out. Past the deadline the caller
gets a retryable `PROVIDER_TIMEOUT`. The vendor may have acted all the same, which
is one more reason for the key.

## How a kind is wired

`port.ts` has the interface, `mock.ts` the mock, and `index.ts` ties them together:

```ts
export const kycProvider = defineProvider<'kyc', KycPort>('kyc', {
  mock: () => createMockKyc(),
})
```

Name the port in the type, or callers can reach into the mock. The adapter is built
at the first `get()`, so a build needs no credentials. Tests swap it with
`kycProvider.override(adapter)`. A new kind also goes into
`src/domain/providers/kinds.ts`, with its deadline.

## Mocks

- **They take time.** What a mock accepts settles after `MOCK_SETTLE_SECONDS`, 20 by
  default, worked out from the clock it is given. Nothing sleeps.
- **Rare cases have magic amounts.** A deposit of 120.13 comes back from the bank.
  Each page has its table.
- **They remember, and do not roll back.** A mock keeps its records in
  `mock_provider_records` and commits at once, on a pool of its own, like a vendor
  would. A handler that fails after its call meets that record on the retry. To
  decide something once, use `updateIf`: `get` and then `update` lets two callers
  through.
