# 0016: Passkeys, with the plugin for sign-in and the app for the rest

Status: accepted

## Context

A code from an authenticator app can be typed into a page that looks
like this one. A passkey cannot: the browser only offers it to the site
it was made for. It is also quicker, and step-up asks often.

Better Auth has a passkey plugin, `@better-auth/passkey`. Read in the
installed version (1.7.27):

- Its check of a passkey always makes a new session. Its challenge does
  not say what it is for, and the session that asked is not compared. So
  it cannot answer "may this session send this withdrawal".
- Its endpoints for adding, renaming and deleting a passkey ask for a
  session and nothing more, and write no audit row.
- It lets a passkey through without the device checking who holds it,
  unless it is told not to.
- The two-factor plugin asks for a code after a password, and not after
  a passkey.

## Decision

- **The plugin signs people in, and does nothing else.** Two of its
  endpoints are on the closed list
  ([ADR 0008](0008-auth-behind-an-adapter.md)). The others answer 404.
- **The app adds, renames and removes passkeys, and checks a step-up**
  (`src/server/auth/better-auth/passkeys.ts`), with the library the
  plugin itself uses, `@simplewebauthn/server`. It writes rows the plugin
  can read. One integration test signs in through the plugin with a
  passkey the app wrote.
- **The device has to check the person, everywhere.** WebAuthn calls it
  user verification: a fingerprint, a face or a PIN. With it a passkey is
  two factors, something the person has and something they are or know,
  so sign-in asks for no code after it. A security key with no PIN is
  refused.
- **The authenticator app comes first.** Adding a passkey needs a
  confirmed one and a fresh proof for `passkey:add`, one per passkey. A
  stolen session cannot add a passkey and stay. Password and code are
  always there as the second way in.
- **No enrolment can start while the step-up kill switch is on.** A
  passkey added with no check would still work after the outage. One
  that was started before, behind a code, can still finish within its
  five minutes.
- **A challenge is good for one try.** It is a row for one user, one
  session, one purpose and, for step-up, one scope. The row is deleted
  before the answer is checked, on a connection of its own, so a refusal
  that rolls the request back does not bring it back. That connection
  comes from a small pool apart from the app's, so a burst of answers
  cannot hold every connection while each waits for one more.
- **A grant counts from the challenge.** The browser's answer carries no
  time, so the evidence is dated when the challenge was made.
- **A passkey belongs to the exact host** of `NEXT_PUBLIC_SITE_URL`. A
  parent domain would let any sibling site ask for it.
- **No proof of the device's make is asked for, or accepted.** For some
  formats the library looks up the revocation address in a certificate
  it was sent. An answer with a certificate is refused before that.

## Consequences

- Someone with a passkey signs in and passes step-up without typing a
  code. Everyone else sees no change.
- Losing the passkey or the authenticator leaves the other. Losing both
  locks the person out, since the app has no recovery yet.
- A forgotten password counts as a loss too. Password and code are one
  way in, and it takes both. Someone who signs in with a passkey may not
  notice that they no longer know the password, and is then one lost
  device from a lockout. The app has no password reset, so the security
  page says it, and recovery is the next thing to build.
- Moving the site to another domain makes every passkey useless.
- Removing a passkey does not end the sessions it opened, and does not
  delete it from the device. The page says both.
- The app writes a table the plugin reads, so the plugin is pinned to
  the version of `better-auth` and the two are upgraded together.
- With Auth0 or Clerk, passkeys live on their side. The adapter's
  `passkeys` is null there, and the app shows no card for them.
- Left out: accounts with only a passkey, passkeys offered in the email
  field, the same passkey on several domains, and recovery.
