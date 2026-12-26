# 0008: Auth behind an adapter, with Better Auth as the default

Status: accepted

## Context

Who is signed in is a question every route and page asks. The answer
comes from an identity provider, and which provider is the choice most
likely to differ between two teams that start from this repo. One wants
everything in its own Postgres. Another already pays for Auth0 or Clerk.

If the provider's SDK is imported wherever a session is needed, changing
provider means touching every route. Step-up makes it worse: each
provider proves a fresh second factor in its own way, and that proof
must not leak into the money routes.

## Decision

The app talks to an interface, `AuthAdapter`
(`src/server/auth/adapter.ts`):

| Member                              | Answers                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `getSession(headers)`               | Who is asking, or nobody                                                                   |
| `credentialKind`                    | A person in a browser, or a machine credential                                             |
| `stepUp.methods`                    | How this user can prove a second factor right now                                          |
| `stepUp.verify`                     | Whether a proof holds, as evidence: method and time                                        |
| `passkeys`                          | The person's passkeys: list, add, rename, remove. Null when the provider keeps them itself |
| `sessions.revokeOthers`             | Ends the user's other sessions                                                             |
| `users.find`, `findMany` and `list` | The user directory, for the ops console. `findMany` names the people on a page in one call |

`AUTH_PROVIDER` selects the adapter: `better-auth` (the default),
`auth0` or `clerk`.

- **Nothing outside `src/server/auth` imports the provider.** One file
  in the browser does too, `src/lib/auth/better-auth-client.ts`, behind
  the matching `AuthClient` interface. ESLint and the layer test refuse
  any other import.
- **The adapter returns evidence, not grants.** `stepUp.verify` says
  how and when a factor was checked. The grant is written by the app, in
  its own table, whatever the provider (ADR 0009).
- **Better Auth is the default.** It runs inside the app and stores
  users, sessions and rate limits in Postgres, in tables under `auth_`.
  Sign-in is email and password, with an authenticator app (TOTP) as the
  second factor, or a passkey ([ADR 0016](0016-passkeys.md)). Sign-up is off unless `AUTH_SIGN_UP_ENABLED` is true.
- **Auth0 and Clerk are stubs.** Their claim mapping is written and
  tested as pure functions: `amr` and `auth_time` for Auth0, the factor
  age in `fva` for Clerk. Reading and verifying the token needs their
  SDK and an account, so every adapter method throws
  `AuthNotConfiguredError` until that part is wired. The SDKs are not
  installed.
- **One contract test suite** (`test/contracts/auth-adapter.ts`) runs
  against every adapter. A wired adapter has to pass it. A stub has to
  say that it is one from every method.
- **Sessions are not cached in a cookie.** Every request reads the
  session row, so ending a session ends it at once.

### The spike: can Better Auth's verify be the step-up check?

The two-factor plugin has an endpoint, `/two-factor/verify-totp`, that
checks an authenticator code. The question was what it does when the
caller already has a session, and whether step-up can call it as a plain
"is this code right" check.

Answered against the installed version (1.7.27) by reading its source
and by running each case against it:

| Called inside a session                        | What it does                                 |
| ---------------------------------------------- | -------------------------------------------- |
| User with a confirmed authenticator            | Keeps the session. No new row, no new cookie |
| User who started enrolment and did not confirm | Confirms it, and replaces the session        |
| Wrong code, many times                         | Does not count toward the lockout            |
| The same code twice                            | Accepts it both times                        |
| Any success                                    | Answers with the session token               |

So it does not rotate the session of an enrolled user, and it is still
not a pure check. It has a side effect for a half-enrolled user, it has
no limit on guesses inside a session, it allows a code to be replayed,
and it returns a secret the caller did not ask for.

**Decision: Better Auth handles sign-in and enrolment. Step-up codes are
checked by the app.** The adapter decrypts the authenticator secret
Better Auth stores and compares the code itself
(`src/server/auth/better-auth/totp.ts`):

- It returns the time step that matched. The grant records it, and a
  unique index refuses a second grant from the same code.
- It only counts an authenticator that was confirmed.
- It has no effect on the session.
- Guesses are limited by the route: ten tries per user in ten minutes.

That limit only holds if the route is the only place a code can be
tried. So the app refuses `/two-factor/verify-totp` for a caller who has
a session, with the same answer for a right and a wrong code. The endpoint
keeps one job: the code at sign-in, where there is no session yet and Better
Auth counts wrong tries. The code that confirms enrolment goes to a route of
the app, since the backup codes and an audit row have to be written with it
([ADR 0027](0027-recovery-opens-the-door-not-the-safe.md)).

The code generator is `@better-auth/utils/otp`, the function Better Auth
itself calls, so the two can never disagree about what a valid code is.
It is checked against the test vectors of RFC 6238.

The plan named `@oslojs/otp` for this. npm marks that package and its
three dependencies as no longer supported, so it was not added.

### Only the endpoints the app uses are served

Better Auth registers many more endpoints than sign-in and enrolment
need: listing and ending sessions, changing the password, showing the
authenticator secret again, turning the second factor off, making backup
codes. Each asks for the session, or the session and the password, and
nothing more. Served as they are, they are ways around step-up that
leave no audit row:

- A stolen session could end the owner's other sessions, the one
  customer action this version puts behind step-up.
- A stolen session with the password could read the authenticator
  secret back, or replace the authenticator, and then pass every
  step-up check.

**Decision: a closed list.** `served-endpoints.ts` names the seven
endpoints the app serves (eight with sign-up on), and everything else
answers 404. A test asks Better Auth for every endpoint it registered
and checks that each one off the list is refused, so an endpoint that
an upgrade or a new plugin adds stays closed until someone lists it on
purpose.

A feature that needs one of the others, such as replacing an
authenticator, gets its own route behind step-up that calls Better Auth
on the server. Server calls are not affected by the list.

## Consequences

- Changing provider is one adapter and one browser client. Routes,
  pages, the step-up guard and the tests do not change.
- The interface is the smallest that the app needs today. It will grow
  when a feature needs more, and every adapter then has to follow.
- The user directory is part of the adapter. With a hosted provider it
  is an API call, so the ops console's list of users gets slower and
  needs paging before it needs anything else.
- `user_roles`, `step_up_grants` and `customers` have no foreign key to
  the auth tables. A user id is opaque text, because with another
  provider the user lives outside this database.
- The app decrypts a secret that belongs to Better Auth's schema. An
  upgrade that changes how the secret is stored breaks step-up, and the
  contract suite and the spike test are there to say so first.
- Email verification is not wired. Better Auth has it. It starts by adding
  its endpoints to the closed list, or by putting them behind a route of the
  app.
- Backup codes, a new password and another authenticator app came later. They
  are the app's own, since each has to hold the money for a day in the same
  transaction ([ADR 0027](0027-recovery-opens-the-door-not-the-safe.md)).
  Better Auth's endpoints for them stay closed.
- Better Auth limits its own endpoints by client address, read from
  `x-forwarded-for`. That is right behind a proxy that overwrites the
  header, as Vercel does. Behind any other proxy, set
  `advanced.ipAddress` in `auth.ts` to the header that proxy controls.
