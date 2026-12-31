# 0008: Auth behind an adapter, with Better Auth as the default

Status: accepted

Date: 2026-11-29

## Context

Every route asks who is signed in, and the identity provider that answers is
the choice most likely to differ between two teams that start here. One wants
everything in its own Postgres. Another already pays for Auth0 or Clerk.

With a provider's SDK imported wherever a session is needed, a change of
provider touches every route. Step-up makes it worse: each provider proves a
fresh second factor in its own way, and that must not leak into the money
routes.

## Decision

The app talks to an interface, `AuthAdapter` (`src/server/auth/adapter.ts`):
sessions, step-up, passkeys, recovery and the user directory. `AUTH_PROVIDER`
selects `better-auth` (the default), `auth0` or `clerk`.

- **Nothing outside `src/server/auth` imports the provider,** except one file
  in the browser behind the matching `AuthClient`. ESLint enforces it.
- **The adapter returns evidence, not grants.** It says how and when a factor
  was checked. The app writes the grant, whatever the provider
  ([ADR 0009](0009-step-up-grants-on-the-server.md)).
- **Better Auth runs inside the app,** with its users and sessions in tables
  under `auth_`. Password and TOTP, or a passkey
  ([ADR 0016](0016-passkeys.md)). Sign-up is off by default.
- **Auth0 and Clerk are stubs.** The mapping of their claims is written and
  tested. The rest needs an SDK and an account, so every method throws
  `AuthNotConfiguredError` until you wire it.
- **One contract suite** (`test/contracts/auth-adapter.ts`) runs against every
  adapter.
- **Sessions are not cached in a cookie.** Every request reads the session
  row, so ending a session ends it at once.

### Step-up codes are checked by the app

Better Auth's `/two-factor/verify-totp` looks like the obvious step-up check.
We read the source of 1.7.27 and ran each case:

| Called inside a session                        | What it does                                 |
| ---------------------------------------------- | -------------------------------------------- |
| User with a confirmed authenticator            | Keeps the session. No new row, no new cookie |
| User who started enrolment and did not confirm | Confirms it, and replaces the session        |
| Wrong code, many times                         | Does not count toward the lockout            |
| The same code twice                            | Accepts it both times                        |
| Any success                                    | Answers with the session token               |

Unlimited guesses, replay and a session token in the answer rule it out. So
Better Auth does sign-in, and the adapter decrypts the stored secret and
compares the code itself (`totp.ts`). It returns the time step that matched,
and a unique index refuses a second grant from the same code. The route allows
ten tries per user in ten minutes.

That limit holds only if no other place accepts a code. The app therefore
refuses `/two-factor/verify-totp` to a caller who has a session, and confirms
an enrolment through a route of its own.

### Only the endpoints the app uses are served

Better Auth registers many more endpoints than sign-in needs. Some of them are
ways around step-up that leave no audit row: a stolen session could end the
owner's other sessions, and with the password it could read the authenticator
secret back and then pass every check.

So `served-endpoints.ts` is a closed list, seven endpoints, or eight with
sign-up on. Everything else answers 404. A test asks the installed version for
every endpoint it registers, so one that an upgrade adds stays closed until
someone lists it. A feature that needs another endpoint gets a route behind
step-up that calls Better Auth on the server.

## Consequences

- A change of provider is one adapter and one browser client. Routes, pages
  and the step-up guard stay.
- With a hosted provider the user directory is an API call, so the console's
  list of users gets slower and needs paging first.
- `user_roles`, `step_up_grants` and `customers` have no foreign key to the
  auth tables. A user id is opaque text, since with another provider the user
  lives elsewhere.
- The app decrypts a secret in Better Auth's schema. An upgrade that changes
  how it is stored breaks step-up. The spike test and the contract suite are
  there to fail first.
- Backup codes and new passwords are the app's own, because each has to hold
  the money for a day in the same transaction
  ([ADR 0027](0027-recovery-opens-the-door-not-the-safe.md)). Email
  verification is not wired.
- Better Auth limits its endpoints by client address, read from
  `x-forwarded-for`. That is right behind a proxy that overwrites the header,
  as Vercel does. Behind another one, set `advanced.ipAddress` in `auth.ts` to
  the header your proxy controls.
