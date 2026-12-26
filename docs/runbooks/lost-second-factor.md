# Runbook: a customer lost their phone and their backup codes

They know the password and cannot get past the code. Somebody who is not them
will tell you the same story, so this takes two people and an identity check.
How it works: [getting back into an account](../auth/recovery.md).

## 1. Look for another way first

- **A backup code.** Ten were shown when they set up the app. Most people have
  them somewhere, in a file or on paper.
- **A passkey** on another device. It signs them in with no code.
- **The old phone.** An app on it goes on working without a SIM card.

With any of them they get back in alone, and you have nothing to decide.

## 2. Find out who it is

Do not go by what they know: the address, the last payments and the date of
birth are what a thief has as well.

1. Call them on a number you had before today, or write to the address of the
   account and wait for the answer. Do not use a number they give you now.
2. Check the person and their document again. One of these, and nothing less:
   - on a video call, with the document in the picture,
   - through the identity provider, as at the start,
   - in person.
3. Open the audit log of the customer and look for **Step-up passed**, **New
   backup codes** and **Passkey added** since the day they say they lost the
   phone. If the app was used after that, somebody has it. Freeze the account
   and go on with [an account was taken over](account-takeover.md). A sign-in is
   not in the log. So if you find nothing, somebody may have been in all the
   same.

## 3. Ask to take it away

An admin presses **Take the second factor away** on the page of the customer,
says how the person was checked, and gives a code. Nothing changes yet.

## 4. Approve it

Somebody else opens the request under `/ops/approvals`. Ask who did the check,
when, and how they reached the customer. Look at step 2.3 yourself. Then approve
or decline.

After that:

- The authenticator app, the backup codes and the passkeys stop working, and
  every session ends.
- Nothing leaves the account for a day. A payout that was on its way waits.
- The customer gets a mail. Tell them to expect it, and not to click anything
  in one that has a link.

## 5. Tell the customer what is next

1. Sign in with the password alone. If they forgot that as well, they ask for a
   link at `/forgot-password`.
2. Set up an authenticator app at once, on the Security page, and save the ten
   codes. Until then the password is all that keeps others out.
3. Money leaves again a day after the new app is on. Setting it up starts the day
   again, so waiting with it wins nothing.

## When something does not fit

- **"The record changed after the request was made."** Somebody got back in or
  signed in with a code of the app or a passkey, or somebody changed the account.
  Ask the customer. If it was them, there is nothing to take away. If it was not,
  somebody has their phone: freeze the account first. Then ask and approve in one
  go, since each new sign-in ends the request again.
- **They cannot wait a day.** Nobody can end the hold, and that is on purpose. It
  is the first thing a thief would ask for.
- **They say that it was not them.** Freeze the account. Until the day is over
  nothing has left.
- **It is a member of staff who is no customer.** The console does this for
  customers alone. Without a backup code or a passkey there is no way back into
  that account. An admin takes its roles away, and gives them to another account
  of the same person ([roles](../ops.md#users)). For one who is a customer too,
  the steps above work, and nobody can take them for themselves.
- **A member of staff got back in by themselves.** For a day they can look at
  everything in the console and freeze an account, and change nothing else. If
  you are not sure that it is them, take their roles away: they see every
  customer.
