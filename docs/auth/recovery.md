# Getting back into an account

Recovery opens the account and not the money
([ADR 0027](../adr/0027-recovery-opens-the-door-not-the-safe.md)): after any of
these steps nothing leaves for a day.

| What is lost                   | The way back                       | What it takes                           |
| ------------------------------ | ---------------------------------- | --------------------------------------- |
| The phone                      | A backup code at sign-in           | The password and one of ten codes       |
| The password                   | A link by mail, `/forgot-password` | The mailbox and the second factor       |
| Both                           | The link, with a backup code       | The mailbox and one of ten codes        |
| The phone and the backup codes | Staff take the second factor away  | An identity check, two people, password |
| The password, no second factor | A link by mail                     | The mailbox                             |

A passkey that still works needs none of these. Each step is in
`src/server/recovery`, and the codes, links and sessions are in
`src/server/auth/better-auth`, behind `RecoveryAuth`.

## What each step ends

Each step is one transaction and one row in `account_recoveries`:

| Step (`kind`)           | Ends                                                                 |
| ----------------------- | -------------------------------------------------------------------- |
| `backup_code`           | Every other session, the code itself                                 |
| `new_password`          | Every other session, every link, the code if it was a backup code    |
| `new_authenticator`     | Every other session, the old app, the old codes, every passkey       |
| `second_factor_removed` | Every session, the app, the codes, every passkey. The password stays |

Setting up the first app of an account is no step. Setting up the next one after
staff took one away is, because the password alone was enough in between. A
request that was under way in a session that ended leaves no app, no passkey and
no codes: it asks under the lock whether its session is still there.

## After every step nothing leaves

For `RECOVERY_HOLD_HOURS`, 24 unless you set it, no withdrawal and no send goes
out. The customer can look, trade, convert and add money. Each step starts the
time again, and nothing in the app ends one early.

- **A new payment** is refused with 409 `RECOVERY_HOLD`.
- **A payment on its way** waits. Its event goes back into the outbox
  (`NotYetError`) without using an attempt, and goes out by itself after the
  hold.
- **A payment being handed over** at that moment is waited for. The hand-over
  and the recovery take the same lock on the customer
  ([why](../flows/account-freeze.md#why-nothing-leaves-afterwards)).
- **What a bank or a custodian has** is not called back.

**Staff** who recovered their own account can read everything in the console and
freeze an account. Everything else there is 403 `RECOVERY_HOLD` for the same
time: whoever took over a reviewer has more than one account to empty.

The owner gets a mail for every step, at the address they had, with the time
until which nothing leaves. It has no link on purpose. It says that a payment
under way goes out by itself after that time, and that a new password ends no
passkey and no backup code. If the mail service refuses it for good, its event
dies and an alert goes out.

## Backup codes

- Ten, with 50 bits each, shown once and kept as `scrypt` hashes. They do not
  depend on `AUTH_SECRET`.
- Each works once. A used one, a wrong one and someone else's are answered the
  same.
- Wrong codes at sign-in count together with those of the app: ten in a row lock
  both for 15 minutes. A passkey still works then, and so does
  [a link](#the-link).
- **A backup code approves nothing.** Step-up does not take one.
- New ones take a fresh code of the app, end the old and send the owner a mail.

Whoever signs in with one is led to setting up an app on the new phone, and can
put it off for an hour. After that it takes another code. A session can go on
for weeks, and whoever steals it must not be able to put their own app in place.

## The link

`POST /api/v1/recovery/password-link` answers 202 and nothing else, whoever has
the address. The route writes one outbox event and looks nobody up.

- The token is 32 random bytes, stored as SHA-256. It stands after the `#`,
  which a browser sends to no server, so it is in no access log and no referrer.
- It works for 20 minutes and once. A new password ends every other link.
- **With a second factor, a new password counts only with it.** Five wrong codes
  end the link. The sign-in lock does not count here: whoever has the password
  could otherwise keep the owner out for good.
- Three links work at a time, and one that a code was tried with counts for an
  hour. So whoever reads the mail has 15 guesses an hour, and a stranger who
  asks in your name can send you up to nine mails an hour.

In development, `pnpm mail:last` prints the last mail
([email](../providers/email.md)).

## When everything is lost

An admin asks to take the second factor away and says how they know it is the
customer. Someone else approves
([second approval](../flows/second-approval.md)). The request lapses when the
customer gets back in first. What to ask is in
[the runbook](../runbooks/lost-second-factor.md).

## In the demo

The routes under `/api/v1/recovery` answer 404, since nobody signs in to the
demo with a password.

## With another provider

Auth0 and Clerk have their own screens for this, and `AuthAdapter.recovery` is
null with them. **The hold does not come by itself then,** and money can leave a
minute after someone got back in on their side. Before you go live, listen to
their webhook or log stream for a changed password and a reset second factor.
For each, call `lockPerson`, `endSessionsOf` and `recordRecovery`
(`src/server/recovery/record.ts`), in that order and in one transaction.

## What it does not do

- It does not know a thief from the owner. The hold and the mail are what is
  left between them and the money.
- It cannot help someone whose mailbox was taken over too. The news goes there.
- It does not change the address of an account, and no address was ever
  confirmed by a mail.
- It tells nobody about a new passkey or a first app. The audit log has both.
- It does not look at the device, the place or leaked passwords.
- It does not keep a thief from trading, at a price that may hurt.
