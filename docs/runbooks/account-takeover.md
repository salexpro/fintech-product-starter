# Runbook: an account was taken over

A customer calls: money is moving and it is not them. Or you see it yourself,
such as a new address and a send to it an hour later.

## 1. Freeze it

Do this first, before you look at anything else. It can be undone.

1. Find the customer by the email they sign in with, a name or an id. The
   console finds a whole address only.
2. Freeze, choose the reason, and give your code. A reviewer or an admin can.
3. Read the answer. It lists what was on its way, with what becomes of each.

From then on no payout, order or conversion of this account goes out, and every
session of it is over. If the answer takes some seconds,
a call to a provider is under way and the freeze waits for it. A payment that
comes after your press does not go out before it.

Do not set the status in the database by hand. That leaves the sessions open and
the orders at the broker, and writes nothing down.

## 2. Go after what has left

- **`left`.** The bank or the network has it. Call the bank with the reference on
  the page of the transfer and ask for a recall. A send on chain cannot be
  called back: note the address for the report.
- **`unknown`.** An earlier try got no answer. Ask the provider about the key on
  the page of the transfer, `payout:<id>`, before you decide anything about it.
- **Settled lately.** Look at the latest transfers too. They have ended and are
  not in the list of what is under way.

## 3. Find out who it is

- Call the customer on a number you had before today. A number or an address
  that was changed lately may be the thief's.
- Look at the saved addresses and when each was added, and at the audit log for
  new passkeys and other sign-in changes.
- Do not tell the customer why the account is paused if it may be a case. Ask
  whoever decides about reports to the authorities first.

## 4. Let it go on

1. Make sure that only the customer can sign in: a new password, their own
   authenticator app, and no passkey they do not know. Take the second factor
   away, which ends the app, the codes and the passkeys of whoever was in there
   ([the runbook](lost-second-factor.md)). It works while the account is
   frozen. Then the customer asks for a new password at `/forgot-password` and
   sets up an app. If the thief has their mailbox, that has to be theirs again
   first.
2. Decide about each parked payout. Fail the ones that were not theirs, which
   gives the money back.
3. An admin asks to let the account go on, with a reason.
4. Somebody else opens the request under `/ops/approvals`, asks how step 1 was
   done, and approves.

Every session ends once more, so the customer signs in again. No parked payout
goes out by this. Send on the ones that were theirs, one by one. From the amount
of `SECOND_APPROVAL_FROM` on each of them takes a second person. A send can also
wait under Travel Rule reviews: ask again there first, which lets its details go,
and then send it on.

## When something does not fit

- **"This changed since you loaded it."** Load the page again. Somebody may have
  frozen it a moment before you.
- **An order is still open after a minute.** The broker has not answered the
  cancel. Look for `order.account_paused` in `/ops/outbox`. If it is dead, find
  out why and requeue it.
- **Nobody is left to approve.** The page of the request says so. Give a second
  person a staff role first ([second approval](../flows/second-approval.md)).

How it works: [Freezing an account](../flows/account-freeze.md).
