# Withdrawal

A customer sends dollars to a linked bank account, or ACUSD to an
address outside the platform. The amount is locked in the transaction
of the request, so it cannot be spent twice while screening and the
payout run. The transfer says "processing" until the money has left
([ADR 0012](../adr/0012-no-optimistic-ui-for-money.md)).

- Rules: `src/domain/transfers`
- Writes, handlers and sweepers: `src/server/transfers`
- Screening: `screen` in `src/server/compliance/screening.ts`
- The bank: the `rails` provider, [docs/providers/rails.md](../providers/rails.md)
- Sends on chain: the `custody` provider, [docs/providers/custody.md](../providers/custody.md)
- Routes: `POST /api/v1/withdrawals`, `GET /api/v1/transfers`,
  `GET /api/v1/transfers/{transferId}`, `GET /api/v1/funding-sources`,
  and for addresses `GET` and `POST /api/v1/destinations` and
  `DELETE /api/v1/destinations/{destinationId}`
- Screens: `/app/withdraw`, `/app/transfers`, `/app/transfers/{id}`

Much of it works as a deposit does: the status sweeper, the retry lane
and what the customer sees. [The deposit flow](deposit.md) has the
detail. This page is about what is different.

## The steps

```mermaid
stateDiagram-v2
    [*] --> created: POST /api/v1/withdrawals, amount locked
    created --> submitting: screening is clear, to a bank
    created --> exchanging: screening is clear, to an address
    created --> held: screening holds it
    created --> failed: the address was removed
    held --> submitting: a person releases it, to a bank
    held --> exchanging: a person releases it, to an address
    held --> rejected: a person rejects it
    held --> failed: the address was removed
    exchanging --> submitting: its Travel Rule record is satisfied
    exchanging --> failed: the provider declined, or the address was removed
    exchanging --> rejected: a person rejects the record
    submitting --> submitted: the bank takes the payout
    submitting --> failed: the bank refuses the first try
    submitted --> settled: the money left
    submitted --> failed
    submitted --> returned: sent back before it settled
    settled --> returned: sent back after it settled
    created --> parked: the retry lane ran out
    submitting --> parked: the retries ran out, one was refused, the customer cannot be paid, or a removed address on a later try
    submitted --> parked
    parked --> settled: a person learns the bank paid it
```

| State        | What it means                             | Ledger                                   |
| ------------ | ----------------------------------------- | ---------------------------------------- |
| `created`    | The customer asked                        | `withdrawal.locked`: available to locked |
| `held`       | Screening wants a person to look first    | Still locked                             |
| `exchanging` | Waits for its Travel Rule record          | Still locked                             |
| `submitting` | Cleared, and about to go to the bank      | Still locked                             |
| `submitted`  | The bank took the payout                  | Still locked                             |
| `settled`    | The money left the platform               | `withdrawal.settled`: locked leaves      |
| `rejected`   | A person refused it in a review. An end   | Lock reverted                            |
| `failed`     | It was refused, failed or stopped. An end | Lock reverted                            |
| `returned`   | The payout came back. An end              | Settlement, if any, and lock reverted    |
| `parked`     | Background work stopped. A person decides | Left as it was: the amount stays locked  |

## The request

`POST /api/v1/withdrawals` is behind step-up. Each withdrawal needs a
fresh code from the authenticator app, asked for this amount and this
payee: the grant for `withdrawal:create` is spent by the write it unlocks,
in the same transaction. If the write fails, the grant is not spent.

In one transaction the route:

1. asks `requireCapability(db, session, 'withdraw')`. Withdrawing also
   needs a second factor set up,
2. checks the amount, 1.00 to 10,000.00 dollars, then whether there is room
   for it, and the account,
3. writes the row as `created`,
4. records the first transition, an audit row and `transfer.created`,
5. posts `withdrawal.locked`, as the last write of the withdrawal,
6. answers 201 with the transfer, which is `processing`.

There is room for what the customer has, less what their limits, new
deposits and sales that have not settled keep back
([what may leave](../limits.md)). Without it the answer is 409:
`LIMIT_REACHED` for a limit of 24 hours or 30 days, `DEPOSIT_NOT_CLEARED`
for money the bank can still take back, `SALE_NOT_SETTLED` for money the
broker has not paid yet, and `RECOVERY_HOLD` for a day after somebody got
back into the account ([recovery](../auth/recovery.md)). Each says how much
may leave now and when more may. For more than the customer has it is
409 `INSUFFICIENT_FUNDS`, and the ledger refuses the lock too, should an
order have taken the money in between.

After each of these nothing is written and the grant is kept. Sent again
under the same key once there is room, the same request goes through.

## Screening

The first handler of a withdrawal asks `screen(tx, request, context)`
whether it may go ahead, with the customer, the amount and the linked
account as the counterparty.

- **Clear**: a send to an address waits for its Travel Rule record
  first ([below](#the-travel-rule)). A bank payout moves to
  `submitting` and the payout event, `transfer.cleared`, is appended. Its handler hands the payout to the
  bank under the key of the step, `payout:<transferId>` (`providerKey`),
  never the event id, so any event that runs the payout again reaches
  the same payout.
- **Hold**: the transfer moves to `held` and stores the hold's id. The
  reason goes into the transitions log for staff. Nothing more happens
  until a person decides.

The holds module tells the transfer what a person decided with one
outbox event on the transfer's own aggregate,
`transfer.screening.decided`, whose payload holds the hold's id and the
resolution. Its handler, `onScreeningDecided` in
`src/server/transfers/handlers.ts`, registered in `screeningHandlers`
in the same file, reads the payload with `screeningEventPayload` and
passes it on by the resolution:

| Resolution | Function              | What it does                                                           |
| ---------- | --------------------- | ---------------------------------------------------------------------- |
| `released` | `onScreeningReleased` | On, as if screening had cleared it. A removed address fails it instead |
| `rejected` | `onScreeningRejected` | `held` to `rejected`, the lock reverted                                |

Each locks the transfer first and acts only on one that is still
`held`, by the hold the payload names. A transfer that is no longer
held does nothing, so a decision that arrives twice, or the other
decision arriving later, changes nothing. The state is read before the
payload: a decision for a transfer that has moved on changes nothing
whatever it carries, so even one that cannot be read never dies and
never holds back the transfer's later events, such as its status
checks. For a transfer that is still held, a payload that cannot be
read, or a decision for another hold, is a bug on one side of the seam
and throws.

A held withdrawal has no deadline of its own: it waits for a person.
If the event that carries their decision dies, the transfer stays in
review with its money locked. The status sweeper counts it as `stuck`
in every run until the event is requeued
([runbook](../runbooks/stuck-background-work.md)).

### What the customer is told

A held withdrawal is `in_review`, with the same sentence whatever the
reason. Telling a customer why a transfer is under review can be an
offence, so the words must not let them work it out: no reason, no
rule, no hint of what was looked at. A withdrawal rejected after a
review is shown as a plain failure, `NOT_COMPLETED`, in the same words
as a failure nobody can explain. The timeline shows "In review" and
then "Withdrawal not completed", and nothing of the hold.

## When the bank sends it back

A payout the receiving bank sends back is undone: the settlement, if
there was one, and then the lock. The money is in the customer's
available balance again. Unlike a late deposit return, this can never
be refused for lack of funds, since it only gives money back.

## To an address

The same machine and the same journals carry a send of ACUSD to an
address outside the platform. The transfer's rail is `chain` and its
asset ACUSD. `withdrawal.settled` moves the tokens from the customer's
locked bucket to `plat:external`: they still exist, at an address the
platform does not hold.

The body of `POST /api/v1/withdrawals` names the place: a
`fundingSourceId` for a bank account, a `destinationId` for an address.
The amount is in the asset of that choice, ACUSD with six decimals,
from 1.000000 to 10,000.000000.

### The list of addresses

A customer keeps a list of addresses (`withdrawal_destinations`). An
address is `0x` and 40 hexadecimal characters, stored in lower case,
and the one of all zeros is refused. Each has a short label.

- **Adding one** is `POST /api/v1/destinations`, behind step-up for
  `destination:add`, for a customer who may withdraw. It writes an
  audit row at `high` severity: a new place for money to go is the
  first thing an account takeover adds.
- **The questions.** Adding one asks who holds the wallet and who
  receives there, for [the Travel Rule](travel-rule.md#the-questions).
  An address from before the app asked cannot be sent to: 409
  `DESTINATION_DETAILS_NEEDED`.
- **The cool-off.** A new address can be used once
  `DESTINATION_COOL_OFF_HOURS` have passed, 24 by default. Zero allows
  it at once. A withdrawal to an address still in its cool-off is
  refused with 409 `DESTINATION_COOLING_OFF`, and the detail says from
  when. The person who really owns the account has that long to notice
  an address they did not add and to remove it.
- **Removing one** is `DELETE /api/v1/destinations/{destinationId}`.
  The row stays with a `removed_at`, so a transfer that went to it
  still says where. The same address can be added again later, and
  starts a new cool-off.
- **Removing one stops a send that has not gone out.** Removing an
  address is the customer's one lever after spotting one they did not
  add. So at each step before a send is handed to the custodian, after
  screening clears it, after a person releases its hold, while its
  Travel Rule record is open and right before the hand-over, the address
  is looked up again. While something is handed over its row is held
  `FOR SHARE`, so a removal comes before that or after it. The customer's
  row is taken first ([the order of locks](../ledger.md#the-order-of-locks)):
  a send that only waits for its turn does not hold a removal up. A removal
  also wakes the sends that wait for
  their record. If it was removed, the send fails with the
  reason `DESTINATION_REMOVED` and its lock is undone. The customer
  is told so, with the public code `ADDRESS_REMOVED`: they removed the
  address themselves, so nothing was sent and the money is available
  again. A send the custodian took still goes. When an earlier try may
  have reached the custodian, with no answer, the send is not failed: it
  is parked with `DESTINATION_REMOVED` and `providerMayHave: true`, and a
  person asks the custodian first.

The request locks the address row against removal until it commits,
so an address cannot be removed between the check and the lock of the
amount.

### The Travel Rule

A send to an address waits in `exchanging` until its Travel Rule record
is satisfied: the provider on the other side has the details, or nothing
has to be exchanged, or a person says how it was met. The customer reads
"Checking the recipient's details". The payout handler asks for the
record again, so no send reaches the custodian without one. It has a
page of its own: [the Travel Rule](travel-rule.md).

### The send

The payout handler hands the send to the custody provider under the
same key as a bank payout, `payout:<transferId>`. The answer is the id
of the send on the network.
The status sweeper then asks for it as for a bank payout. A confirmed
send is final: unlike a bank payout, it is not watched for a return.
A send that fails on the network gives the tokens back.

## The retry lane

As for a deposit. A bank that is down keeps the transfer in
`submitting` while the outbox retries the payout. On the last attempt
the transfer is parked with `PROVIDER_RETRIES_EXHAUSTED`, and the
amount stays locked: the bank may still have taken the payout, and
giving the money back on a guess could pay it out twice. The customer
keeps seeing "processing" until a person has looked.

A payout the bank refuses on its first try fails, and the amount is
given back. A refusal on a later try is parked with `REFUSED_ON_RETRY`
instead: the first try may have reached the bank and its answer got
lost. A bank that honours the idempotency key never refuses a payout it
took, but one that does not could, and the money would go out twice.

A person takes it out of `parked` as for a deposit, from the ops
console ([leaving parked](deposit.md#leaving-parked)):

| Parked from  | May go to                         |
| ------------ | --------------------------------- |
| `created`    | `created`, `failed`               |
| `submitting` | `submitting`, `settled`, `failed` |
| `submitted`  | `submitted`, `settled`, `failed`  |

`settled` is for a payout the bank made after all: it posts the
settlement, and the money is not given back twice. A withdrawal parked
before screening is never sent on to the payout. One sent back to
`submitting` gets a new payout event, and the payout is asked for again
under `payout:<transferId>`: a bank or custodian that took it the
first time answers with that same payout, and nothing goes out twice.

## A customer who can no longer be paid

Screening that clears a withdrawal, a person who releases its hold and a
satisfied Travel Rule record decide about the transfer and not about the
customer. Right before the
payout the app looks at the customer again. One who is not `active`, whose
account was frozen since they asked, or whose user no longer holds the
`customer` role, is not paid. Nothing is
sent and the money stays locked. The transfer is parked at `submitting`
with `CUSTOMER_NOT_PAYABLE`, the customer still sees "processing", and
a person decides: sending it back to `submitting` pays it out once the
customer can be paid, and `failed` gives the money back.

The payout handler asks again before it calls the provider, also for a
payout parked for another reason. It holds the customer's row until the
provider has answered, so a freeze comes before the call or after it, and the
payouts of one customer go out one at a time
([freezing an account](account-freeze.md#why-nothing-leaves-afterwards)). A
payout sent back to `submitting`
while the customer still cannot be paid is parked again with
`CUSTOMER_NOT_PAYABLE`, and nothing is sent. It is never failed there:
the handler may be running again after a payout the provider took. The
park's detail says `providerMayHave: true` in that case (a retry, or a
resumed payout). Before ending such a transfer, a person asks the
provider whether it holds a payout under the key `payout:<transfer id>`:
if it does, settle the transfer; only if it does not, fail it. Failing
a payout the provider took would give the customer the money twice.

The ops console helps with both. On a withdrawal that can go back to
`submitting`, the page says whether the customer can be paid right now,
by the same check the payout makes, and warns that carrying on parks it
again if not. When the park says the provider may have the payout, the
page says so, with the key to ask under, before anyone fails it. The
payout handler asks again whether the customer can be paid before it
calls the provider. The server fails a payout the provider may have
only with the note "Confirmed with the provider", and never settles one
that did not reach it ([ops.md](../ops.md#resolving-a-parked-transfer)).

## Trying it

Sign in as Jordan Lee, give the account a balance with
`pnpm persona:fund jordan 250.00`, open `/app/withdraw` and send
`40.00`. The form asks for a code first (`pnpm persona:code jordan`).
The home page shows the amount as set aside at once, and the transfer
completes about 20 seconds later.

`40.17` keeps the bank down: the transfer stays "processing" and is
parked once the outbox's retries run out, an hour or two later, with
the money still locked. `40.15` is refused by the bank and the money
comes back at once. `40.66` is held by screening: the transfer shows
as in review until Riley Chen releases or rejects it at `/ops/holds`.

To send ACUSD, give Jordan some with `pnpm persona:fund jordan 50
ACUSD`, or convert dollars at `/app/convert`. The seed gives Jordan two
addresses with no cool-off: "Demo wallet", and "Watched wallet", which
is on the mock screening's watch list, so a send to it is held, and an
account at a made-up exchange, which then takes its details. An
address added in the card under the form waits out the cool-off. To
try one at once, start the app with `DESTINATION_COOL_OFF_HOURS=0`.
Then choose "To an address" in the form.
`25.13` fails on the network and the tokens come back. See
[docs/providers/custody.md](../providers/custody.md#magic-amounts).

## From server code

```ts
import { createWithdrawal } from '~server/transfers'

await withTx(db, (tx) =>
  createWithdrawal(tx, {
    customerId,
    amount: 40_00n,
    fundingSourceId: 'fs_demo_savings',
    actor: { type: 'system' },
    trigger: 'system',
    now: new Date(),
  })
)
```

For ACUSD to an address, pass `destinationId` in place of
`fundingSourceId`, with the amount in minor units of ACUSD.

It locks the amount and throws an `ApiProblem` with the code
`INSUFFICIENT_FUNDS` when it is not there, `LIMIT_REACHED`,
`DEPOSIT_NOT_CLEARED` or `SALE_NOT_SETTLED` when there is no room for it,
`DESTINATION_COOLING_OFF` for an address still in its cool-off, or
`DESTINATION_DETAILS_NEEDED` for one that says nothing of its holder. It does not check step-up
or the customer's capability: those belong to the route.
