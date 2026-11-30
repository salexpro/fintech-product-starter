# Withdrawal

A customer sends dollars to a linked bank account. The amount is locked
in the transaction of the request, so it cannot be spent twice while
screening and the payout run. The transfer says "processing" until the
bank has paid it out ([ADR 0012](../adr/0012-no-optimistic-ui-for-money.md)).

- Rules: `src/domain/transfers`
- Writes, handlers and sweepers: `src/server/transfers`
- Screening: `screen` in `src/server/compliance/screening.ts`
- The bank: the `rails` provider, [docs/providers/rails.md](../providers/rails.md)
- Routes: `POST /api/v1/withdrawals`, `GET /api/v1/transfers`,
  `GET /api/v1/transfers/{transferId}`, `GET /api/v1/funding-sources`
- Screens: `/app/withdraw`, `/app/transfers`, `/app/transfers/{id}`

Much of it works as a deposit does: the status sweeper, the retry lane
and what the customer sees. [The deposit flow](deposit.md) has the
detail. This page is about what is different.

## The steps

```mermaid
stateDiagram-v2
    [*] --> created: POST /api/v1/withdrawals, amount locked
    created --> submitting: screening is clear
    created --> held: screening holds it
    held --> submitting: a person releases it
    held --> rejected: a person rejects it
    submitting --> submitted: the bank takes the payout
    submitting --> failed: the bank refuses it
    submitted --> settled: the money left
    submitted --> failed
    submitted --> returned: sent back before it settled
    settled --> returned: sent back after it settled
    created --> parked: the retry lane ran out
    submitting --> parked
    submitted --> parked
```

| State        | What it means                                     | Ledger                                   |
| ------------ | ------------------------------------------------- | ---------------------------------------- |
| `created`    | The customer asked                                | `withdrawal.locked`: available to locked |
| `held`       | Screening wants a person to look first            | Still locked                             |
| `submitting` | Cleared, and about to go to the bank              | Still locked                             |
| `submitted`  | The bank took the payout                          | Still locked                             |
| `settled`    | The money left the platform                       | `withdrawal.settled`: locked leaves      |
| `rejected`   | A person refused it after a hold. An end          | Lock reverted                            |
| `failed`     | The bank refused it or reported it failed. An end | Lock reverted                            |
| `returned`   | The payout came back. An end                      | Settlement, if any, and lock reverted    |
| `parked`     | Background work stopped. A person decides         | Left as it was: the amount stays locked  |

## The request

`POST /api/v1/withdrawals` is behind step-up. Each withdrawal needs a
fresh code from the authenticator app: the grant for
`withdrawal:create` is spent by the write it unlocks, in the same
transaction. If the write fails, the grant is not spent.

In one transaction the route:

1. asks `requireCapability(db, session, 'withdraw')`. Withdrawing also
   needs a second factor set up,
2. checks the amount, 1.00 to 10,000.00 dollars, and the account,
3. writes the row as `created` and posts `withdrawal.locked`,
4. records the first transition, an audit row and `transfer.created`,
5. answers 201 with the transfer, which is `processing`.

When the customer does not have the amount available, the ledger
refuses the lock and the route answers 409 `INSUFFICIENT_FUNDS`, with
nothing written and the grant kept. Sent again under the same key once
the money is there, the same request goes through.

## Screening

The first handler of a withdrawal asks `screen(tx, request, context)`
whether it may go ahead, with the customer, the amount and the linked
account as the counterparty.

- **Clear**: the transfer moves to `submitting` and the payout event,
  `transfer.cleared`, is appended. Its handler hands the payout to the
  bank with the event id as the key.
- **Hold**: the transfer moves to `held` and stores the hold's id. The
  reason goes into the transitions log for staff. Nothing more happens
  until a person decides.

The holds module tells the transfer what a person decided with an
outbox event on the transfer's own aggregate. Each decision has a
function of its own in `src/server/transfers/handlers.ts`, and both are
registered in one place, `screeningHandlers` in the same file:

| Event                         | Function              | What it does                            |
| ----------------------------- | --------------------- | --------------------------------------- |
| `transfer.screening.released` | `onScreeningReleased` | `held` to `submitting`, then the payout |
| `transfer.screening.rejected` | `onScreeningRejected` | `held` to `rejected`, the lock reverted |

Each reads the hold's id through `screeningEventPayload` and acts only
on a transfer that is still `held` by that hold. A transfer that is no
longer held does nothing, so a decision that arrives twice, or the
other decision arriving later, changes nothing. A decision for another
hold is a bug on one side of the seam and throws.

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

## The retry lane

As for a deposit. A bank that is down keeps the transfer in
`submitting` while the outbox retries the payout. On the last attempt
the transfer is parked with `PROVIDER_RETRIES_EXHAUSTED`, and the
amount stays locked: the bank may still have taken the payout, and
giving the money back on a guess could pay it out twice. The customer
keeps seeing "processing" until a person has looked.

## Trying it

Sign in as Jordan Lee, give the account a balance with
`pnpm persona:fund jordan 250.00`, open `/app/withdraw` and send
`40.00`. The form asks for a code first (`pnpm persona:code jordan`).
The balance shows the amount as locked at once, and the transfer
completes about 20 seconds later.

`40.17` keeps the bank down: the transfer stays "processing" and is
parked a few minutes later, with the money still locked. `40.15` is
refused by the bank and the money comes back at once. A hold needs the
screening check of the holds module, which holds amounts ending in 66.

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

It locks the amount and throws an `ApiProblem` with the code
`INSUFFICIENT_FUNDS` when it is not there. It does not check step-up
or the customer's capability: those belong to the route.
