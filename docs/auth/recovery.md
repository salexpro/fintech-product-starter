# Getting back into an account

For somebody who forgot the password, lost the phone, or both. The decision
behind it is in
[ADR 0027](../adr/0027-recovery-opens-the-door-not-the-safe.md): recovery opens
the account and not the money.

| What is lost                   | The way back                       | What it takes                           |
| ------------------------------ | ---------------------------------- | --------------------------------------- |
| The phone                      | A backup code at sign-in           | The password and one of ten codes       |
| The password                   | A link by mail, `/forgot-password` | The mailbox and the second factor       |
| Both                           | The link, with a backup code       | The mailbox and one of ten codes        |
| The phone and the backup codes | Staff take the second factor away  | An identity check, two people, password |
| The password, no second factor | A link by mail                     | The mailbox                             |

A passkey that still works is a way in too. It needs none of these.

- Rules and mails: `src/domain/recovery`
- What each step does: `src/server/recovery`
- Codes, links and sessions: `src/server/auth/better-auth`, behind
  `RecoveryAuth` (`src/server/auth/recovery-auth.ts`)
- Screens: `/sign-in`, `/forgot-password`, `/new-password`,
  `/app/settings/security`

## The steps

```mermaid
stateDiagram-v2
    state "signed out" as out
    state "back in, the old app still works" as withoutApp
    state "back in" as back
    state "password only" as passwordOnly
    [*] --> out
    out --> withoutApp: password and a backup code
    out --> withoutApp: link and a backup code
    out --> back: link and a code of the app
    withoutApp --> back: first code of a new app
    out --> passwordOnly: staff take the second factor away
    passwordOnly --> back: sign in, set up a new app
    back --> [*]: a day later money leaves again
```

Each arrow into the account is one transaction, and one row in
`account_recoveries` (`kind`, `at`, `holds_until`). The first app of an account
that never had one is no step. The next app after staff took one away is, as
`new_authenticator`: since then the password alone was enough, so it may be
somebody else who sets it up.

| Step (`kind`)           | Ends                                                                 |
| ----------------------- | -------------------------------------------------------------------- |
| `backup_code`           | Every other session, the code itself                                 |
| `new_password`          | Every other session, every link, the code if it was a backup code    |
| `new_authenticator`     | Every other session, the old app, the old codes, every passkey       |
| `second_factor_removed` | Every session, the app, the codes, every passkey. The password stays |

Every one of them starts the hold. What a step-up code let through ends with
its session. A request that was under way in a session that ended leaves no app,
no passkey and no backup codes: it asks under the lock whether its session is
still there, and is answered 401. All but `new_authenticator` also end a sign-in
that waits for its code. After that one it takes a code of the new app, or a new
backup code.

## After every step nothing leaves

For `RECOVERY_HOLD_HOURS`, 24 unless you set it, no withdrawal and no send
goes out. The customer can look, trade, convert and add money. Each step starts
the time again. The hold a step wrote stays as it is when the setting changes,
and nothing in the app ends one early.

- **A payment asked for in that time** is refused with 409 `RECOVERY_HOLD`. The
  form says so before anything is typed, and asks for no code
  ([limits](../limits.md)). The API looks at the code first: without one the
  answer is 403 `STEP_UP_REQUIRED`.
- **A payment that was on its way** waits. Its event goes back in the outbox
  until the hold is over (`NotYetError`), and no attempt is counted. Then it
  goes out by itself. The customer sees until when on its page, and whom to
  tell if it is not theirs. One in review is promised no time: it waits for a
  decision too.
- **A payment that is being handed over** at that very moment is waited for.
  The hand-over and the recovery take the same lock on the customer, so one of
  them is first ([why](../flows/account-freeze.md#why-nothing-leaves-afterwards)).
- **What a bank or a custodian has** is not called back.

**Staff** who got back into their own account can look at everything in the
console and freeze an account. Everything else there is refused for the same
time, with 403 `RECOVERY_HOLD`: whoever took over a reviewer has more than one
account to empty.

The owner gets a mail for every step, at the address they had, with the time
until which nothing leaves. It has no link on purpose. It also says what goes on
without them: a payment that has not gone out yet does so by itself after that
time. And it says what still opens the account: a new password ends no passkey
and no backup code, also not one that somebody else made. A mail service that
refuses it does not end the matter: its event is tried for an hour or more and
is then dead, so staff see it and the alert goes out
([what to do](../runbooks/stuck-background-work.md#3-a-dead-event)).

## Backup codes

- Ten, with 50 bits each, shown once: when the app is set up, and when the
  person makes new ones on the Security page with a fresh code of the app. New
  ones end the old.
- The owner gets a mail when somebody makes new ones. It holds nothing back,
  since what it opens is the account, and a code used there starts the hold.
- Kept as `scrypt` hashes. Nobody can read them again, and they do not depend
  on `AUTH_SECRET`.
- A code is typed in any case, with or without the dash. `O` counts as zero, and
  `I` and `L` as one.
- Each works once, also when it comes twice at the same moment. A used one, a
  wrong one and one of somebody else are answered the same.
- A wrong one at sign-in counts with the wrong codes of the app. Ten in a row
  lock the sign-in for both for 15 minutes. A passkey still works then, and so
  does [a link](#the-link).
- A backup code approves nothing. Step-up does not take one.
- When the answer to a sign-in is lost on the way, its code is spent all the
  same. The person takes another one.

Whoever comes in with one is led to setting up an app on the new phone. They
can put it off: until then the old app works, and the Security page offers the
setup again for an hour. After that it takes another code. A session can go on
for weeks, and somebody who steals it must not be able to put their own app in
place.

That is also how somebody changes phones who still has the old one.

## The link

`POST /api/v1/recovery/password-link` with an address is answered with 202 and
nothing in it, whoever has the address. The route writes the address and one
outbox event, and looks nobody up. Background work does that, and deletes the
address.

- The token is 32 random bytes. The database has its SHA-256.
- It stands after the `#` of the link, which a browser sends to no server. So
  it is in no access log and in no referrer.
- It works for 20 minutes and once. A new password ends every other link of
  the person.
- Where there is a second factor, a new password counts only with it. After
  five wrong codes the link is worth nothing.
- The lock after ten wrong codes at sign-in does not count here, and a right
  code ends it. Whoever has the password can lock the sign-in again and again,
  and a new password is what stops them.
- A person has three at a time that work. Whoever asks for more gets the same
  answer and no mail. So a stranger who asks in your name can send you up to
  nine mails an hour, and cannot leave you without a link that works.
- One that a code was tried with counts for an hour, also when it works no
  more. So whoever reads the mail has 15 guesses an hour, however many links
  they ask for.
- A try that got no answer from the mail service may have gone out. The next
  try has a link of its own, so there can be two mails, and both links work.

In development the mail stays with the mock: `pnpm mail:last` prints it
([email](../providers/email.md)).

## When everything is lost

Staff take the second factor away: `POST
/api/ops/v1/customers/{customerId}/second-factor/remove`. An admin asks and says
how they know that it is the customer, somebody else approves, and nothing
happens before that ([second approval](../flows/second-approval.md)). The
request lapses when the customer gets back in by themselves first, in any of the
ways above, or signs in with the app or a passkey. Somebody who signed in with
one of those two and has signed out again is not seen. What to do and what to
ask is in [the runbook](../runbooks/lost-second-factor.md).

## In the demo

Nobody signs in to the demo with a password, so the routes under
`/api/v1/recovery` answer 404 there and the pages point to the demo page. A
visitor who sets up an authenticator app of their own gets their backup codes
and can make new ones. The demo people keep their sign-in as it is.

## With another provider

Auth0 and Clerk have their own screens for a lost password and a lost phone,
and `AuthAdapter.recovery` is null with them. **The hold does not come by
itself then.** Without it, money can leave a minute after somebody got back in
on their side. Before you go live with one of them, listen to their webhook or
log stream for a changed password and for a second factor that was reset. For
each, call `lockPerson`, `endSessionsOf` and `recordRecovery`
(`src/server/recovery/record.ts`), in that order and in one transaction.

## What it does not do

- It does not know a thief from the owner. Whoever has what it takes gets in,
  and the hold and the mail are what is left between them and the money.
- It cannot help somebody whose mailbox was taken over too. The news about the
  recovery goes there.
- It does not change the address of an account. Nothing in the app does, and
  no address was ever confirmed by a mail.
- It tells nobody about a new passkey, or about the first app of an account. The
  audit log has both, and a passkey takes a fresh code of the app.
- It does not look at who asks: no check of the device, of the place or of a
  leaked password.
- It does not keep a thief from trading. What they buy or sell stays in the
  account, at a price that may hurt.
