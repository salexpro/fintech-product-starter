# Freezing an account

When an account is taken over, one member of staff finds the customer, sees what
is under way and freezes the account. Unfreezing takes two.

A frozen account has the status `restricted`: the customer can sign in and see
everything, and can move nothing. Why it is one and two is in
[ADR 0026](../adr/0026-one-person-freezes-two-let-it-go-on.md), and what to do
at night in [the runbook](../runbooks/account-takeover.md).

A reviewer or an admin freezes alone, with a fresh code. An admin asks to
unfreeze, and it always takes a second approval, whatever `SECOND_APPROVAL_FROM`
says: that setting is about amounts, and an account has none. Nobody does any of
it for their own account.

The reason comes from a list (`src/domain/customers/freeze.ts`) and goes into
the audit log. The customer is told that the account is paused, in one line over
every page, and never why.

## What a freeze does

In one transaction it locks the customer's row, sets the status, counts the
freeze (`customers.freezes`), writes an audit row at `critical`, ends every
session and every step-up grant, and asks for a cancel of each open order. The
answer lists everything that is under way and what becomes of it.

It moves no money and does not ask the ledger, so it works while TigerBeetle is
down.

## Why nothing leaves afterwards

Checking "is the account active" and then calling the bank is not enough. A
freeze can land between the two, and the money leaves after staff were told that
it cannot. So the question comes with a lock
(`src/server/customers/standing.ts`):

- Whoever hands something to a provider takes the customer's row and makes the
  call in the same transaction.
- A freeze takes the same row, and so does a request of the customer.

One of them is first. Either the call is over before the freeze commits, or it
is not made. Everyone takes the row alone and stands in line
([the order of locks](../ledger.md#the-order-of-locks)), so new payouts cannot
keep a freeze waiting. The price is that the provider calls for one customer go
one at a time.

A provider that hangs holds a freeze up until the deadline of its call, five
seconds (`PROVIDER_DEADLINE_MS`). After that nobody here knows whether the
provider took it. The freeze goes through, and the answer says so: `unknown`.

One call is still made for a frozen account, and it brings money in. A deposit
the bank may already have is asked for again under the same key, because its
money will come and needs a record.

## What becomes of each thing

The console shows the first sentence before a freeze and the second after it.

The customer reads "Stopped" on a withdrawal that is certain not to have gone
out, and that stays after unfreezing until staff decide. One that may have left
stays "Processing", since nobody can say that it was not sent
(`src/server/transfers/hand-over.ts`). Partners and webhooks still say
`processing`.

| What       | Where it is                           | Effect    | Before                                                                                       | After                                                                                        |
| ---------- | ------------------------------------- | --------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Withdrawal | `created`                             | `stops`   | Not sent yet. A freeze stops it before it goes out.                                          | Not sent. It stops before it goes out.                                                       |
| Withdrawal | `held`                                | `stops`   | Held by screening. After a freeze a release does not send it.                                | Held by screening. A release does not send it now.                                           |
| Send       | `exchanging`                          | `stops`   | Waits for its Travel Rule record. A freeze stops it here.                                    | Waits for its Travel Rule record. An approval does not send it now.                          |
| Withdrawal | `submitting`, not tried yet           | `stops`   | About to go to the bank. A freeze stops it.                                                  | Not sent to the bank. It stops here.                                                         |
| Send       | `submitting`, not tried yet           | `stops`   | About to go to the custodian. A freeze stops it.                                             | Not sent to the custodian. It stops here.                                                    |
| Withdrawal | `submitting` or `parked` after a try  | `unknown` | An earlier try may have reached the bank. Ask the bank.                                      | An earlier try may have reached the bank. Ask the bank.                                      |
| Send       | `submitting` or `parked` after a try  | `unknown` | An earlier try may have reached the custodian. Ask the custodian.                            | An earlier try may have reached the custodian. Ask the custodian.                            |
| Withdrawal | `parked` before any try               | `stops`   | Nothing was sent. It waits for a person to decide.                                           | Nothing was sent. It waits for a person to decide.                                           |
| Withdrawal | `submitted`, or `parked` from there   | `left`    | The bank has it. It cannot be called back.                                                   | The bank has it. It cannot be called back.                                                   |
| Send       | `submitted`, or `parked` from there   | `left`    | It is on the network. It cannot be called back.                                              | It is on the network. It cannot be called back.                                              |
| Deposit    | `created`, the bank was not asked     | `stops`   | The bank has not been asked for it yet. A freeze ends it.                                    | The bank was not asked for it. It ends here.                                                 |
| Deposit    | `created` after a try, or at the bank | `stays`   | On its way in. It stays in the account once it is there.                                     | On its way in. It stays in the account once it is there.                                     |
| Deposit    | `parked`                              | `stays`   | It waits for a person to decide.                                                             | It waits for a person to decide.                                                             |
| Order      | `created`, not tried yet              | `stops`   | Not at the broker yet. A freeze ends it.                                                     | Not sent to the broker. It ends here.                                                        |
| Order      | `created` after a try                 | `stops`   | An earlier try may have reached the broker. A freeze asks, and cancels it if it did.         | The broker is asked whether it has it, and to cancel it.                                     |
| Order      | At the broker                         | `stops`   | At the broker. A freeze asks the broker to cancel it.                                        | The broker is asked to cancel it. What filled before stays.                                  |
| Conversion | `locked`, not tried yet               | `stops`   | Not at the issuer yet. A freeze ends it.                                                     | Not sent to the issuer. It ends here.                                                        |
| Conversion | `locked` after a try                  | `stays`   | An earlier try may have reached the issuer. If it did, it finishes and stays in the account. | An earlier try may have reached the issuer. If it did, it finishes and stays in the account. |
| Conversion | `submitted`                           | `stays`   | The issuer has it. It finishes, and stays in the account.                                    | The issuer has it. It finishes, and stays in the account.                                    |

A payout that stops is parked with `CUSTOMER_NOT_PAYABLE`, its money still
locked. An order, a conversion or a deposit that stops ends with
`ACCOUNT_PAUSED` or `ACCOUNT_FROZEN` and gives everything back. A send that has
not told the other provider who the customer is does not do so any more. Its
record waits for a reviewer.

## Unfreezing

`POST /api/ops/v1/customers/{customerId}/unfreeze` files a request
([second approval](second-approval.md)). When someone else approves it, the
status is `active` again, and every session ends once more: whoever was in the
account could have signed in again while it was frozen.

**No payment goes out by unfreezing.** The thief may have asked for what was on
its way. Every transfer, order and conversion remembers how often the account
had been frozen when it was asked for (`customer_freezes`), and one with a lower
count than the customer's stops at the hand-over.

Parked payouts stay parked and are listed on the customer's page. An admin sends
each one on or gives the money back, on the page of the transfer. That is a
decision about one payment, so it takes over the count of that moment, and a
later freeze stops it again. From `SECOND_APPROVAL_FROM` on it takes two people,
whatever the payout was parked for, and both decide after the last freeze.

For a send whose details were held back, ask again on its Travel Rule record
first. That lets the details go and not the money: the send stops once more
before the payout and waits for the decision above.

A request to unfreeze lapses if the customer's record changes while it waits.

## Finding the customer

`POST /api/ops/v1/customers/search` finds a customer by id, by a whole email
address or by the first three letters or more of a name. Part of an address
finds nothing, because it would list everybody at a company. "Ines" does not
find "Inês". It is a POST so that what was typed is in no URL.

Opening a customer's page writes an audit row, `customers.customer.viewed`, once
an hour for each member of staff.

## What it does not do

- It does not call back what a provider has. Ask the bank.
- It does not change a password, a passkey or an authenticator app. Before you
  ask to unfreeze, make sure that only the customer can sign in. Staff can take
  a second factor away ([the runbook](../runbooks/lost-second-factor.md)).
- No rule freezes an account. `freezeAccount` takes a system actor, and nothing
  calls it that way.
