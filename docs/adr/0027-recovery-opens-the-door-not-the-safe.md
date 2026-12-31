# 0027: Recovery opens the door, not the safe

Status: accepted

Date: 2026-12-26

## Context

Somebody who forgot the password or lost the phone was locked out for good. The
app had no backup codes, no way to a new password and no way to change the
authenticator app.

Recovery is also how accounts are stolen. Whoever holds the mailbox, the phone
or a photo of the backup codes comes in through the door that was built for the
owner, and with a fresh second factor of their own. So the question is not only
who gets in. It is what they can do on that day, and whether the owner hears of
it in time.

## Decision

- **After any recovery nothing leaves for 24 hours** (`RECOVERY_HOLD_HOURS`). A
  backup code, a new password, a new authenticator app and a second factor
  taken away by staff each start it, and each step starts it again. The
  customer can look, trade, convert and add money, and is told why the rest
  waits. The setting can be shorter and cannot be off.
- **The next app after staff took one away is a step too**, however late it
  comes. Since then the password alone opened the account, so the app may be
  somebody else's. Without this, whoever has the password could wait for the
  day to pass, set up an app and send the money in the same minute.
- **The hold is asked for where the money is handed over**, under the same lock
  a freeze takes ([ADR 0026](0026-one-person-freezes-two-let-it-go-on.md)). A
  payout that was on its way waits for the hold to end and goes out then. No
  person has to decide about each, since most recoveries are honest.
- **The owner is told by mail**, at the address they had, for every step. They
  are told of new backup codes too, with no hold: with the password, one of them
  lets somebody in without the phone, and the hold starts when it is used.
- **Everything of a step is one transaction**: the code that is spent, the
  hold, the sessions that end, the audit row, the mail and the new session.
  There is no session after a recovery without its hold.
- **No session from before is left**, nor anything that could become one: a
  sign-in that waits for its code, and one with the old password that is under
  way at that moment. After a new app one that waits stays, and takes a code of
  that app. A request that was under way in an old session leaves no
  app, no passkey and no backup codes: under the lock it looks once more
  whether its session is there.
- **The link in a mail is half of what it takes.** Where the account has a
  second factor, the new password counts only with a code of it. Whoever reads
  somebody's mail has the link too.
- **Whoever asks for a new password learns nothing.** The request writes down
  the address and looks nobody up. The answer is the same for every address,
  and so is the work behind it.
- **The old authenticator works until the new one has.** The account is never
  left with a password alone because somebody closed a page. The first code of
  the new app ends the old app, the old codes and every passkey: they may all
  be on the phone that is lost.
- **Staff are held as well.** For the same time a member of staff who got back
  in can look, and freeze an account. The console takes no other change from
  them: whoever took over a reviewer has more than one account to empty.
- **Staff can take a second factor away, and never alone.** An admin says how
  they know that it is the customer, and somebody else agrees. The password
  stays, so two members of staff who mean harm do not get in either.

## What Better Auth does, and what the app does itself

We read what version 1.7.27 does, in its code. It is good at signing people
in, so that stays its job: the password step, the count of wrong codes and the
lock after ten, the hash of a password, the session and its cookie. The start
of the first authenticator stays with it too.

Its backup codes are encrypted, not hashed, and it has a function that reads
them all again. It uses a code up with a check that two requests cannot both
pass, and that is right. But it opens the session on its own, so the hold, the
audit row and the mail would come after it, in another transaction or not at
all. The app has codes of its own.

Its password reset has a token that works once and ends the sessions if a
setting says so. Four things do not hold what is promised above:

- The token alone sets the password. No second factor is asked for.
- Links sent before stay good after the password changed.
- The token is stored as it is, unless `verification.storeIdentifier` says
  `hashed`.
- An address it knows costs a write and the mail, and one it does not know a
  read. Its own comment calls that a mitigation.

It also takes `trustDevice` with a code, which skips the code on that browser
for 30 days. That would outlive the phone, so the app refuses it.

## What was turned down

- **Codes hashed with a key.** It is faster and as safe while the key is.
  `scrypt` needs no key. So the codes still work after `AUTH_SECRET` was
  replaced, which is when nobody's authenticator does.
- **A token derived from a secret and the id of the request.** The mail could be
  tried again with the same link. But whoever learns the secret could work out
  every open link. Each try makes its own random one instead, and a person may
  get two mails.
- **Signing in with a link alone.** It makes the mailbox the only key.
- **Parking the payouts that were on their way**, as a freeze does. A person
  would have to look at the payments of everybody who lost a phone.
- **A way for staff to end the hold.** It would be the first thing a thief asks
  support for.

## Consequences

- An honest customer who loses a phone cannot send money for a day. That is the
  price, and the app says so before they ask for a code.
- A thief who holds the mailbox and the second factor, or who has a code and
  the password, gets in and can wait a day. The mail is what stands against
  that, and it goes to a mailbox they may hold.
- What a bank or a custodian has already is not called back.
- For somebody who has no second factor, the mailbox is all it takes.
- With Auth0 or Clerk these ways back are on their side. The hold is not: the
  app has to be told of each recovery ([how](../auth/recovery.md#with-another-provider)).
