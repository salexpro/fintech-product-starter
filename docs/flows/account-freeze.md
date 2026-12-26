# Freezing an account

An account is taken over at night. Somebody on staff finds the customer,
sees where the money is and what is on its way, and stops all of it with
one press. Later somebody else looks at it and lets it go on.

A frozen account has the status `restricted`. The customer can sign in and
see everything, and can move nothing. The decision behind it is in
[ADR 0026](../adr/0026-one-person-freezes-two-let-it-go-on.md), and what to do
when it happens is in the runbook
[An account was taken over](../runbooks/account-takeover.md).

## Who may

| Action                         | Who               | People                                                |
| ------------------------------ | ----------------- | ----------------------------------------------------- |
| Find a customer, open the page | Every staff role  | One                                                   |
| Freeze                         | Reviewer or admin | One, with a fresh code. Speed matters                 |
| Let the account go on          | An admin asks     | Always two. Somebody else who may approve confirms it |

Letting an account go on takes a second person whatever
`SECOND_APPROVAL_FROM` says, also when it is unset. That setting is about
amounts, and an account has none. Nobody freezes, asks or approves for their
own account: to them it does not exist.

The reason comes from a list in `src/domain/customers/freeze.ts`, and goes
into the audit log and the story on the page. The customer is told that the
account is paused, in one line over every page of the app
(`src/components/app/PausedLine.tsx`), and never why.

## What a freeze does

`POST /api/ops/v1/customers/{customerId}/freeze`, in one transaction:

1. Lock the customer's row. This waits for a call to a provider that is
   under way for this customer, and for what stood in line before it (see
   below).
2. Check the version the person looked at, their role, and that it is not
   their own account.
3. Set the status and count the freeze (`customers.freezes`). Write the
   move, and an audit row at `critical`.
4. End every session of the customer, and every code they have given.
5. Append one `order.account_paused` event for each open order, whose
   handler asks the broker to cancel it.
6. Answer with everything that is under way, and what becomes of it.

It moves no money by itself and does not ask the ledger, so it works while
TigerBeetle is down.

## Why nothing leaves afterwards

Checking "is the account active" and then calling the bank is not enough.
Somebody can freeze the account between the two, and the money leaves after
they were told that it cannot. So the question comes with a lock
(`src/server/customers/standing.ts`):

- Whoever hands something to a provider takes the customer's row, and makes
  the call in the same transaction.
- A freeze takes the same row.

One of the two is first. Either the call is over before the freeze commits,
or the call is not made. A request of the customer takes the row too
(`requireCapability`): it is in before the freeze, which then stops it, or it
is refused with `ACCOUNT_RESTRICTED`.

Nobody shares the row, so they stand in line in the order they came
([the order of locks](../ledger.md#the-order-of-locks)). A payout or a request
that comes while a freeze waits does not go before it, however many there are.
The price is that the calls for one customer go one at a time.

A provider that hangs holds a freeze up until the deadline of the call, five
seconds for a bank, a custodian, the broker and the issuer
(`PROVIDER_DEADLINE_MS`). What stood in line before the freeze has its turn
first: at most one call for each run of background work, and what the customer
had asked for by then. After a deadline nobody here knows whether the provider
took it. The freeze goes through, and the answer says so: `unknown`.

`src/server/customers/freeze.integration.test.ts` takes everything a customer
can have under way to every step it can be at, freezes the account there, and
checks each call to a provider against the state that anybody else could read
at that moment.

One call is still made for a frozen account, and it brings money in. A deposit
that the bank was asked for without an answer is asked for again under the same
key. The bank may have it, and then its money comes and needs a record.

## What becomes of each thing

The page shows the first sentence while the account is active, and the second
once it is frozen. The table is held to `src/domain/customers/under-way.ts` by
a test.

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

A payout that stops is parked as `CUSTOMER_NOT_PAYABLE`, with its money still
set aside. An order, a conversion and a deposit that stop end with
`ACCOUNT_PAUSED` or `ACCOUNT_FROZEN`, and give everything back.

A send that has not told the other provider who the customer is does not do so
once the account was frozen, also when the account goes on before its turn
comes. Its record waits for a person as `CUSTOMER_NOT_PAYABLE`.

## Letting the account go on

`POST /api/ops/v1/customers/{customerId}/unfreeze` files a request
([second approval](second-approval.md)) and changes nothing. Once somebody
else approves it:

- The status is `active` again, with the move, both people and an audit row.
- Every session ends once more. Whoever was in the account could sign in
  again while it was frozen, and would still be there when money can leave.
- **No payment goes out by that.** Whoever was in there may have asked for
  what was on its way. Every transfer, order and conversion keeps how often
  the account had been frozen when it was asked for
  (`customer_freezes`). When the customer's count is higher at the hand-over,
  it stops, also after the account goes on.

Parked payouts stay parked and are listed on the page. A person sends each one
on from the page of the transfer, or gives the money back. Sending one on is a
decision about that payment, so it keeps the count of that moment. A freeze
that comes later stops it again.

From the amount of `SECOND_APPROVAL_FROM` on, that decision takes two people
([second approval](second-approval.md)). Why the payout was parked makes no
difference. One that has waited since before the freeze, because its bank was
down, would go out by this decision as well. Both people decide after the last
freeze: a request that still waits when another freeze comes is out of date.

For a send whose details were held back, a person asks again on the page of its
Travel Rule record. Only then does the other provider hear of the customer.
That lets the details go and not the money: before the payout the send stops
once more, and waits for the decision above.

If the customer's record changes while the request to let the account go on
waits, for example because somebody closed the account, that request lapses.

## The page of a customer

`POST /api/ops/v1/customers/search` finds a customer by id, by a whole email
address or by the start of a name, three letters at least. A part of an
address finds nothing: it would list everybody at a company. Letters are
compared as they are, so "Ines" does not find "Inês". It changes nothing, and
is a POST so that what was typed is in no URL. `GET /api/ops/v1/customers`
lists every customer, the newest first.

`GET /api/ops/v1/customers/{customerId}` is everything about one: who they
are, what they have, what they may do now by the rules their own app asks,
what is under way, the latest of each, open holds, saved addresses, and the
story of the status. All of it is read at one moment, but for the prices and,
with the ledger in TigerBeetle, the balances. A part that has a screen of its
own needs the permission of that screen and is `null` without it.

Opening the page writes an audit row, `customers.customer.viewed`, once an
hour for each member of staff. It is in the audit log and not in the trail of
the page, which is about the account.

How the two look is in [the console](../ops.md#customers).

## What it does not do

- It does not call back what a provider has. A person asks the bank.
- It does not change a password, a passkey or an authenticator app. Staff can
  take the second factor away with a request of its own
  ([the runbook](../runbooks/lost-second-factor.md)). The person
  who asks to let an account go on says how it is sure that only the customer
  can sign in now, and the one who approves is reminded to ask.
- It does not freeze by a rule. `freezeAccount` takes a system actor, and
  nothing in the app calls it that way.
- It sends the customer no message. The only mail in this starter is about
  getting back into an account ([recovery](../auth/recovery.md)).
