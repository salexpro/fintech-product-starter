# 0026: One person freezes an account, two let it go on

Status: accepted

Date: 2026-12-26

## Context

The code had a status `restricted` and no way to set it. When an account is
taken over, a person on staff has to stop it at once, at night and alone. What
they are then told, that nothing leaves any more, has to be true.

It is easy to get wrong in three ways. The status is checked when the customer
asks, and what was asked for a minute ago still goes out. It is checked again
before the payout, and the freeze lands between the check and the call to the
bank. Or the account is let go on later, and the payment of whoever was in
there goes out with it.

## Decision

- **One person freezes, with a fresh code.** Waiting for a second one costs
  more than a freeze that was wrong. It takes nothing away: the money stays
  where it is, and the account can go on.
- **Two people let it go on, always.** That lets money leave again, and is
  what somebody who works with the thief would ask for. `SECOND_APPROVAL_FROM`
  does not turn it off, since that is an amount and an account has none. An
  admin asks, and a reviewer or another admin approves (ADR 0020).
- **The question before a hand-over comes with a lock.** Whoever calls a
  provider holds the customer's row until the call is over, and a freeze takes
  the same row. So a call ends before the freeze commits or is not made.
  Nobody shares the row, not with another call and not with a request of the
  customer. They stand in line, so a freeze waits for what came before it,
  five seconds at most for one call, and for nothing that comes later.
- **A count, and not a time, says what was on its way.** Each freeze counts up
  on the customer, and each transfer, order and conversion keeps the count it
  was asked for under. A lower one stops at the hand-over, also after the
  account goes on. It needs no clock, and the lock puts a request before a
  freeze or after it. To send such a payment on is a decision about money,
  whatever else it was parked for, so from the amount of ADR 0020 on it takes
  two people, who both decide after the last freeze.
- **What cannot be known is said.** A try that got no answer may have reached
  the bank. The page says so and names whom to ask. It never says "not sent"
  about it.
- **The sessions end, and end again.** At the freeze, and when the account
  goes on: somebody could sign in while it was frozen and wait.
- **The customer is never told why.** It may be a case, and to tell them can be
  an offence. They read that the account is paused, and whom to contact.

## What was turned down

- **A shared lock for the calls,** so that two payouts of one customer go out
  at once. Postgres lets a new shared lock go before a freeze that waits for
  the whole row. Whoever was in the account could keep the freeze waiting by
  asking for more, and what they asked for went out meanwhile. Two deposits
  that shared the row also waited for each other when both came to be booked.
- **Closing the user's sign-in.** The customer would call support to ask what
  happened to their money. They can see everything instead.
- **A flag on every payment, set by the freeze.** The freeze would have to lock
  each of them, while their handlers lock the payment first and the customer
  second. The two would wait for each other.
- **Failing the payouts and giving the money back.** It is the safer place for
  the money only when the account is safe. A payout stays parked with its money
  set aside, and a person decides.
- **An alert to the other people on staff.** The list of frozen accounts and the
  audit log show it. Nobody is woken up by it.

## Consequences

- The calls to providers for one customer go one at a time, and what that
  customer asks for waits meanwhile. A run of background work that stands in
  line does nothing else.
- A provider that hangs holds a freeze up for one call, and once more for each
  call that stood in line before the freeze. There is at most one for each run
  of background work.
- An adapter of a broker or an issuer has to answer whether it has a request
  under a key (`findOrder`, `find`). Without that, money of an order that may
  have been placed could be given back.
- Somebody with two staff accounts is still two people to the app, as for every
  approval.
