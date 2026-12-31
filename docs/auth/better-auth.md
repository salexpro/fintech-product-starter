# Auth with Better Auth

Better Auth is the default provider. It runs inside the app and keeps users,
sessions and rate limits in the app's own Postgres. The app never calls it
directly: it sits behind the `AuthAdapter`
([ADR 0008](../adr/0008-auth-behind-an-adapter.md)), and all of it is in
`src/server/auth/better-auth`.

Wired: email and password, an authenticator app (TOTP),
[passkeys](../adr/0016-passkeys.md), sessions of 12 hours without activity, and
sign-up, which is off by default. Backup codes and new passwords are the app's
own ([recovery](recovery.md)). Email verification is not wired.

## Settings

| Variable               | What it is                                                                      |
| ---------------------- | ------------------------------------------------------------------------------- |
| `AUTH_PROVIDER`        | `better-auth`, the default                                                      |
| `AUTH_SECRET`          | Signs session cookies and encrypts authenticator secrets. 32 characters or more |
| `AUTH_SIGN_UP_ENABLED` | `true` lets visitors create an account                                          |
| `NEXT_PUBLIC_SITE_URL` | The origin people browse. Any other origin is refused                           |

Make a secret with `openssl rand -base64 32`. In production the app refuses to
start without one, or with the public development value.

**Do not just replace `AUTH_SECRET`.** That signs everyone out and makes every
authenticator secret unreadable. Rotate it
([rotating a secret](../runbooks/secret-rotation.md#auth_secret)).

In production `NEXT_PUBLIC_SITE_URL` has to match the address in the browser, or
sign-in is refused. In development the app also accepts the local address the
request was sent to, so sign-in still works when Next.js moves to port 3001.

## Trying it locally

```bash
docker compose up -d
pnpm db:migrate
pnpm db:seed            # adds seven demo users and prints their emails
pnpm dev
```

Every demo user has the password the seed prints, and `pnpm persona:code jordan`
prints Jordan's authenticator code. Sam Patel has no authenticator yet. The seed
adds these users only to a database on this machine, since their credentials are
public. A demo deployment sets itself up ([demo mode](../demo.md)).

## Passkeys

A passkey belongs to one site: the host of `NEXT_PUBLIC_SITE_URL`, exactly.

- `http://localhost` works on any port. `http://127.0.0.1` does not.
- A preview deployment on another host cannot use the passkeys of the site.
- **After a move to another domain no passkey works any more.** People sign in
  with password and code and add new ones.

A first passkey needs a confirmed authenticator app. Password and code stay the
second way in and cannot be removed.

## Upgrading Better Auth

Run `pnpm test` and `pnpm test:integration`. These tests rest on the internals
of the installed version:

- `schema.test.ts` compares the tables it expects with
  `src/server/db/schema/auth.ts`. For a field it reports, add the column and run
  `pnpm db:generate`.
- `served-endpoints.integration.test.ts` checks that every endpoint off the
  closed list answers 404. If it fails because a listed one was renamed, update
  the list.
- `two-factor-spike.integration.test.ts` and `recovery.integration.test.ts` hold
  what the app relies on in the two-factor plugin, such as the name of its
  cookie for a waiting sign-in.
- `passkeys.integration.test.ts` signs in with a passkey the app wrote. Move
  `@better-auth/passkey` and `better-auth` together: they are pinned to one
  version.

## Switching away

Set `AUTH_PROVIDER` to `auth0` or `clerk` and follow [auth0.md](auth0.md) or
[clerk.md](clerk.md). Nothing outside `src/server/auth` reads the `auth_`
tables.
