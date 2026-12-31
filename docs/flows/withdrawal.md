# Withdrawal

A customer sends dollars to a linked bank account, or ACUSD to an address
outside the platform. The amount is locked in the transaction of the request, so
it cannot be spent twice while screening and the payout run.

It shares its rules (`src/domain/transfers`), its status sweeper and its retry
lane with [the deposit](deposit.md). What follows is what differs. Dollars go
out through [`rails`](../providers/rails.md), ACUSD through
[`custody`](../providers/custody.md).

## The steps

```mermaid
stateDiagram-v2
    [*] --> created: POST /api/v1/withdrawals, amount locked
    created --> submitting: screening is clear, to a bank
    created --> exchanging: screening is clear, to an address
    created --> held: screening holds it
    created --> failed: the address was removed
    held --> submitting: released, to a bank
    held --> exchanging: released, to an address
    held --> rejected: a reviewer rejects it
    held --> failed: the address was removed
    exchanging --> submitting: its Travel Rule record is satisfied
    exchanging --> failed: the provider declined, or the address was removed
    exchanging --> rejected: a reviewer rejects the record
    submitting --> submitted: the bank takes the payout
    submitting --> failed: the bank refuses the first try
    submitted --> settled: the money left
    submitted --> failed
    submitted --> returned: sent back before it settled
    settled --> returned: sent back after it settled
    created --> parked: the retry lane ran out
    submitting --> parked: the retries ran out, one was refused, the customer cannot be paid, or a removed address on a later try
    submitted --> parked
    parked --> settled: the bank turns out to have paid it
```

The money stays in `locked` from the request until the end. `settled` posts
`withdrawal.settled`. `rejected`, `failed` and `returned` give it back. A
`parked` one keeps its lock until an admin decides.

## The request

`POST /api/v1/withdrawals` is behind step-up, with a fresh code for this amount
and this payee. The grant is spent in the transaction of the write, so a write
that fails keeps it ([step-up](../step-up.md)).

The route checks that the customer may withdraw, which takes a second factor
too, and the amount: 1.00 to 10,000.00. It writes the row, the transition, the
audit row and `transfer.created`, and posts the lock last. These refuse it, all
with 409, and nothing is written:

| Code                         | Why                                                       |
| ---------------------------- | --------------------------------------------------------- |
| `INSUFFICIENT_FUNDS`         | More than the customer has                                |
| `LIMIT_REACHED`              | A velocity limit, over 24 hours or 30 days                |
| `DEPOSIT_NOT_CLEARED`        | The bank can still take the deposit back                  |
| `SALE_NOT_SETTLED`           | The broker has not paid for the shares yet                |
| `RECOVERY_HOLD`              | [Recovery](../auth/recovery.md) of the account, for a day |
| `DESTINATION_COOLING_OFF`    | The address is too new                                    |
| `DESTINATION_DETAILS_NEEDED` | The address has no Travel Rule details                    |

The answers for a limit, a deposit, a sale and a recovery say how much may leave
now and when more may ([limits](../limits.md)). Sent again under the same key
once there is room, the same request goes through.

## Screening

The first handler asks `screen(tx, request, context)`.

- **Clear**: a bank payout moves to `submitting`, and its handler hands it to
  the bank under `payout:<transferId>`. A send to an address first waits for its
  [Travel Rule record](#the-travel-rule).
- **Hold**: the transfer waits in `held` until a reviewer decides
  ([screening holds](screening-holds.md)). There is no deadline.

The decision comes back as one event, `transfer.screening.decided`. Its handler
acts only on a transfer that is still `held`, by the hold the event names. The
state is read before the payload, so a decision that arrives twice or late does
nothing and cannot die and block the transfer's later events. If the event dies
while the transfer is held, the money stays locked, and the sweeper counts the
transfer as `stuck` until the event is requeued.

The customer reads "In review", in the same words whatever the reason, and after
a rejection a plain `NOT_COMPLETED`. Telling a customer why a transfer is under
review can be an offence.

## When the bank sends it back

The settlement is undone, if there was one, and then the lock. Unlike a returned
deposit, this can never be refused for lack of funds.

## To an address

The same machine and journals carry a send of ACUSD, with the rail `chain`. The
body names a `destinationId` in place of a `fundingSourceId`, and the amount has
six decimals. Settling moves the tokens to `plat:external`: they still exist, at
an address the platform does not hold. A confirmed send is final and is not
watched for a return.

### The list of addresses

An address is `0x` and 40 hexadecimal characters, stored in lower case. Mixed
case is a checksum ([EIP-55](https://eips.ethereum.org/EIPS/eip-55)): one that
does not fit is a typo, and the form and the route refuse it. Screens and the API
show every address with its capitals.

- **Adding one** takes a step-up code (`destination:add`) and writes an audit
  row at `high`: a new payee is the first thing an account takeover adds. It
  also asks who holds the wallet
  ([the questions](travel-rule.md#the-questions)).
- **The cool-off.** A new address can be used after
  `DESTINATION_COOL_OFF_HOURS`, 24 by default. That is the owner's time to
  notice one they did not add. Zero turns it off.
- **Removing one stops a send that has not gone out.** It is the customer's one
  lever, so the address is looked up again at every step before the hand-over,
  with its row held `FOR SHARE` while something is handed over. The send fails
  with `DESTINATION_REMOVED`, and the customer is told so. If an earlier try may
  have reached the custodian, it is parked instead, and an admin asks the
  custodian first. A send the custodian took still goes.

### The Travel Rule

A send waits in `exchanging` until its record is satisfied, and the customer
reads "Checking the recipient's details". The payout handler asks for the record
again, so no send reaches the custodian without one
([the Travel Rule](travel-rule.md)).

## The retry lane

A bank that is down keeps the transfer in `submitting` while the outbox retries.
After the last attempt it is parked with `PROVIDER_RETRIES_EXHAUSTED` and the
amount stays locked. The bank may have taken the payout, and giving the money
back on a guess could pay it out twice.

A refusal on the first try fails the payout and gives the money back. **A
refusal on a later try parks it** with `REFUSED_ON_RETRY`: the first try may
have reached the bank and only its answer got lost. A bank that honours
idempotency keys never refuses a payout it took. One that does not could.

An admin takes it out of `parked` ([how](deposit.md#leaving-parked)):

| Parked from  | May go to                         |
| ------------ | --------------------------------- |
| `created`    | `created`, `failed`               |
| `submitting` | `submitting`, `settled`, `failed` |
| `submitted`  | `submitted`, `settled`, `failed`  |

- **Back to `submitting`** asks for the payout again under the same key. A bank
  that took it the first time answers with that payout.
- **`settled`** is for a payout the bank made after all. The server refuses it
  for one that never reached the bank.
- **`failed`** gives the money back. When the park says `providerMayHave: true`,
  ask the bank first whether it holds a payout under `payout:<transferId>`.
  Failing one it took gives the customer the money twice, so the server takes it
  only with the note "Confirmed with the provider".

## A customer who can no longer be paid

A cleared screening or a released hold decides about the transfer and not about
the customer. So the payout handler looks at the customer right before it calls
the provider, and holds their row until the provider has answered. One who is
not `active`, was frozen since they asked, or lost the `customer` role is not
paid: the transfer is parked with `CUSTOMER_NOT_PAYABLE` and the money stays
locked
([why nothing leaves after a freeze](account-freeze.md#why-nothing-leaves-afterwards)).

It is never failed there, because the handler may be running after a payout the
provider took. The console says whether the customer can be paid right now, by
the same check, before an admin sends it on
([resolving a parked transfer](../ops.md#resolving-a-parked-transfer)).

## Trying it

As Jordan Lee: `pnpm persona:fund jordan 250.00`, then send `40.00` from
`/app/withdraw`, with a code from `pnpm persona:code jordan`. It completes in
about 20 seconds.

- `40.15` is refused by the bank, and the money comes back at once.
- `40.17` keeps the bank down: parked an hour or two later.
- `40.66` is held by screening until Riley Chen decides at `/ops/holds`.
- For ACUSD, `pnpm persona:fund jordan 50 ACUSD` and choose "To an address". The
  seeded addresses have no cool-off, and one is on the mock's watch list.
  [The magic amounts](../providers/custody.md#magic-amounts).

From server code, call `createWithdrawal` from `~server/transfers` inside
`withTx`. It locks the amount and throws an `ApiProblem` with a code from the
table above. It checks neither step-up nor the customer's capability.
