# Auth with Better Auth

Better Auth is the default provider. It runs inside the app and keeps
users, sessions and rate limits in the app's own Postgres. Nothing else
has to be signed up for.

The app never calls it directly. It sits behind the `AuthAdapter` (see
[ADR 0008](../adr/0008-auth-behind-an-adapter.md)).

## What is wired

- Email and password sign-in.
- An authenticator app (TOTP) as the second factor, asked for at
  sign-in and for step-up.
- Sign-in with a passkey, and step-up with one. The plugin
  (`@better-auth/passkey`) does the sign-in and nothing else. The app
  adds, renames and removes passkeys itself, behind step-up
  ([ADR 0016](../adr/0016-passkeys.md)).
- Sessions in the `auth_session` table, read on every request. A
  session lasts 12 hours without activity.
- Rate limits on the auth endpoints, counted in `auth_rate_limit`.
- Sign-up, off by default.

Backup codes and the way to a new password are the app's own. Better Auth has
both, and [ADR 0027](../adr/0027-recovery-opens-the-door-not-the-safe.md) says
why they are not used. How they work is in [recovery.md](recovery.md).

Not wired yet: email verification. Better Auth supports it.

## Where it lives

| File                                               | What it does                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| `src/server/auth/better-auth/auth.ts`              | The configuration                                                      |
| `src/server/auth/better-auth/adapter.ts`           | The `AuthAdapter` over it                                              |
| `src/server/auth/better-auth/totp.ts`              | The app's own check of a step-up code                                  |
| `src/server/auth/better-auth/passkeys.ts`          | Adding, naming and removing passkeys, and step-up with one             |
| `src/server/auth/better-auth/second-factor.ts`     | Which app a person has, how often a code may be tried, and another app |
| `src/server/auth/better-auth/backup-codes.ts`      | Backup codes, as hashes                                                |
| `src/server/auth/better-auth/password-links.ts`    | Links to a new password                                                |
| `src/server/auth/better-auth/recovered-session.ts` | A session after a recovery, in the transaction of it                   |
| `src/server/auth/better-auth/late-sign-in.ts`      | Refuses a sign-in that a recovery has overtaken                        |
| `src/server/auth/better-auth/user-lock.ts`         | Holds a person, and asks whether a session is still there              |
| `src/server/auth/better-auth/provision.ts`         | Creates users for the seed and the tests                               |
| `src/server/auth/better-auth/handler.ts`           | Serves its endpoints, with a 503 when there is no database             |
| `src/server/auth/better-auth/served-endpoints.ts`  | The closed list of its endpoints that are served                       |
| `src/app/api/auth/[...all]/route.ts`               | The route for those endpoints                                          |
| `src/lib/auth/better-auth-client.ts`               | The one file in the browser that calls them                            |
| `src/server/db/schema/auth.ts`                     | Its tables, under the `auth_` prefix                                   |

## Settings

| Variable               | What it is                                                                      |
| ---------------------- | ------------------------------------------------------------------------------- |
| `AUTH_PROVIDER`        | `better-auth`. It is the default, so it can be left out                         |
| `AUTH_SECRET`          | Signs session cookies and encrypts authenticator secrets. 32 characters or more |
| `AUTH_SIGN_UP_ENABLED` | `true` lets visitors create an account. Defaults to `false`                     |
| `NEXT_PUBLIC_SITE_URL` | The origin people browse. Requests from any other origin are refused            |
| `DATABASE_URL`         | Where the tables are                                                            |

Outside production `AUTH_SECRET` falls back to a public development
value, so the app runs after `docker compose up`. In production there is
no fallback: with a database and no secret the app refuses to start, and
it refuses the development value too.

Make a secret with `openssl rand -base64 32`. Changing it signs
everyone out and makes every stored authenticator secret unreadable. People
would need a backup code to sign in, and set up their authenticator again. Rotate it with
Better Auth's versioned `secrets` option instead of replacing it.

In production `NEXT_PUBLIC_SITE_URL` has to match the address in the
browser, or sign-in is refused as a request from another origin.

In development the app also accepts the local address a request was sent
to, so sign-in works when the app runs on another port, for example when
Next.js moves to 3001 because 3000 is taken. A page on any other origin
is still refused. See `src/server/auth/better-auth/local-origin.ts`.

## Trying it locally

```bash
docker compose up -d
pnpm db:migrate
pnpm db:seed            # adds seven demo users and prints their emails
pnpm dev
```

Open http://localhost:3000/sign-in. Every demo user has the password
the seed prints. Four of them have an authenticator app already.
`pnpm persona:code jordan` prints the code that app would show. Sam
Patel has none, which is how to try the setup in
`/app/settings/security`.

The demo users have public credentials. The seed adds them only to a
database on this machine (localhost, 127.0.0.1 or ::1), writes the
reference data alone anywhere else, and does not run in demo mode. A
demo deployment sets itself up through its reset route (see
[demo.md](../demo.md)). In demo mode the password form's endpoint and
the start of enrolment are not served: the demo users are entered from
`/demo`, which signs them in on the server.

## Step-up

Better Auth is not asked whether a step-up code is right. The adapter
decrypts the stored secret and checks the code itself, for the reasons
in ADR 0008. The flow is in [step-up.md](../step-up.md).

## Passkeys

A passkey belongs to one site: the host of `NEXT_PUBLIC_SITE_URL`,
exactly, and never a parent domain.

- `http://localhost` works on any port. `http://127.0.0.1` does not: a
  passkey needs a name, and the button says to open localhost.
- A preview deployment on another host cannot use the passkeys of the
  site.
- After the site moves to another domain, no passkey works any more.
  People sign in with their password and code, and add new ones.

The person needs a confirmed authenticator app before the first passkey.
Password and code stay the second way in, and neither can be removed in
this version.

- Someone who loses a passkey signs in with password and code, and
  removes it.
- Someone who loses the authenticator still signs in with a passkey, and
  passes step-up with it. To set up another app they sign in with a backup
  code, which ends the passkeys too.
- Someone who loses everything goes through [recovery](recovery.md).

## Upgrading Better Auth

These tests are the ones to watch:

- `schema.test.ts` asks the installed version which tables and fields it
  expects and compares them with `src/server/db/schema/auth.ts`. A field
  that an upgrade adds fails here, by name.
- `two-factor-spike.integration.test.ts` keeps the plugin from finishing an
  enrolment inside a session, and has the app do it.
- `recovery.integration.test.ts` (`src/app/api/v1/recovery`) goes through every
  way back with the real endpoints. It breaks when the plugin names its cookie
  for a waiting sign-in differently (`two_factor`), or keeps its count of wrong
  codes somewhere else.
- `served-endpoints.integration.test.ts` asks the installed version for
  every endpoint it has and checks that each one off the closed list
  answers 404. An endpoint that an upgrade adds is refused until it is
  listed. If the test fails because a listed endpoint was renamed,
  update the list in `served-endpoints.ts`.
- `passkeys.integration.test.ts` signs in through the plugin with a
  passkey the app wrote. If the plugin changes how it stores a key, this
  fails first. `@better-auth/passkey` is pinned to the version of
  `better-auth`, so move the two together.
- `adapter.integration.test.ts` runs the adapter contract suite and
  signs in through the real endpoints. A new or renamed column shows up
  here as a failed query.

After an upgrade, run `pnpm test` and `pnpm test:integration`. For a
field the schema test reports, add the column to
`src/server/db/schema/auth.ts` and run `pnpm db:generate` to write its
migration.

## Switching away

Set `AUTH_PROVIDER` to `auth0` or `clerk` and follow
[auth0.md](auth0.md) or [clerk.md](clerk.md). The `auth_` tables can
stay or go. Nothing outside `src/server/auth` reads them.
