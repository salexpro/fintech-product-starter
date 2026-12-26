# Rails: bank transfers

The `rails` kind moves dollars between the platform and a customer's
bank account: a deposit pulled from a linked account, and a payout sent
to one. How a deposit and a withdrawal use it is in
[the deposit flow](../flows/deposit.md) and
[the withdrawal flow](../flows/withdrawal.md).

- The port: `src/server/providers/rails/port.ts`
- The mock: `src/server/providers/rails/mock.ts`
- The handle: `railsProvider` in `src/server/providers/rails/index.ts`
- The setting: `RAILS_PROVIDER`, `mock` by default

## The port

```ts
interface RailsPort {
  submitDeposit(input: RailsSubmitInput): Promise<{ reference: string }>
  submitPayout(input: RailsSubmitInput): Promise<{ reference: string }>
  getTransfer(reference: string, now: Date): Promise<RailsTransfer>
}
```

- **`submitDeposit` and `submitPayout`** hand a transfer over. The input
  carries the amount in cents as a `bigint`, the id of the linked
  account and an idempotency key. The key names the transfer and the
  step, `deposit:<transferId>` or `payout:<transferId>` (`providerKey`),
  never the outbox event that makes the call. A call repeated after a
  crash, a requeue or a resume under a new event gets the first answer
  and moves no money twice.
- **`getTransfer`** says where a transfer stands: `pending`, `settled`,
  `returned` or `failed`, with a reason for the last two. The app asks
  it again and again, because nothing calls the app back in this phase.
- **The reason** is whatever the bank says: one of the app's codes, a
  bank's own return code such as `R01-NSF`, or words. The app never
  stores it as it comes. `reasonFromProvider` in
  `src/domain/transfers/reasons.ts` maps it to a code the app knows,
  `RETURNED_BY_BANK` for a return and `PROVIDER_FAILED` for a failure
  unless it is one of the app's own, and the bank's words go in the
  `detail` of the move as `providerReason`, for staff. A reason that
  is not a code would otherwise fail the CHECKs on the reason columns,
  and the return would never be booked.
- **Failures** are a `ProviderError`. An outage is retryable. A refusal
  that will not change is not, and has the code `PROVIDER_REJECTED`.
  The message is for the log and is never shown to a customer.

A transfer that is `settled` can still come back as `returned` later.
Banks do send money back after it arrived, days or weeks later, so the
app keeps asking until the return window has passed:
`BANK_RETURN_WINDOW_HOURS`, 60 days unless set, and one hour with the
mock ([the deposit flow](../flows/deposit.md#the-return-window)).

## The mock

The mock runs inside the app. It keeps what it was handed in
`mock_provider_records` through `mockStore('rails')`, and works out the
status from two times: when the transfer was handed over, and the clock
it is asked with. A transfer is `pending` until `MOCK_SETTLE_SECONDS`
have passed, 20 by default, and `settled` after.

A second hand-over under one key stores nothing and returns the first
reference, as a bank answers an instruction it has already taken.

### The account a withdrawal is screened with

A bank withdrawal is screened against the bank account it goes to. The
demo gives each funding source a made-up account number
(`fundingAccountNumber` in `src/server/transfers/funding-accounts.ts`)
and screening gets that number, never the app's id for the linked
account. Ops sees it masked, as `****4821`. A real integration passes
the account number, or the token or masked identifier its screening
provider reads, of the account the customer linked at the rails
provider.

### Magic amounts

The cents of the amount pick a rare case. They hold for a deposit and
for a payout alike. Any other amount settles after the delay. Cents
ending in 66 are left to screening, which holds a withdrawal for review.

| Amount ends in | Outcome         | What happens                                                                      |
| -------------- | --------------- | --------------------------------------------------------------------------------- |
| `13`           | `returned`      | The bank sends the transfer back at the moment it would have settled              |
| `14`           | `returned_late` | The transfer settles, and the bank sends it back some time after                  |
| `15`           | `rejected`      | The provider refuses the transfer for good when it is handed over                 |
| `16`           | `down_twice`    | The provider is down for the first two tries of the hand-over and takes the third |
| `17`           | `down`          | The provider is down for every try of the hand-over                               |

For example, a deposit of `120.13` comes back before it settles, and a
withdrawal of `40.17` waits until the app stops trying and parks it.

A late return comes one mock delay after the first answer that said
`settled`, and never more than 60 seconds after it, so it lands well
inside the hour the app watches a transfer of the mock bank.

The table is printed from `railsOutcomes` in the mock, and a test fails
when the two disagree. Cents ending in 18, 19, 21, 22 and 23 settle as
any other amount, and come out wrong on the bank's statement
([statements](statements.md#magic-amounts)).

## A real adapter

Add its name to `rails` in `PROVIDER_ADAPTERS`, write it next to the
mock, and keep the promises in
[ADR 0011](../adr/0011-mock-providers-by-default.md). Two of them
matter most here:

- Pass the key through as the bank's idempotency key. The app relies on
  a repeated call taking no second action.
- Map every answer about a transfer to the four statuses, and every
  failure to a `ProviderError` with the right `retryable`. When in
  doubt, retryable: a transfer that keeps being tried ends up parked
  where a person sees it, and one given up on too early may be undone
  after the bank went on to move the money.
