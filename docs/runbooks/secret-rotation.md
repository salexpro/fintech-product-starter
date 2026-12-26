# Runbook: rotating a secret

Use this when a secret may have leaked, when someone who knew it
leaves, or on a schedule. Each section says where the secret lives,
what changing it does, the steps, and the check at the end.

A setting changes a deployment only when it is built again. Every
"redeploy" below means: in the Vercel project, redeploy the current
production deployment, so it is built with the new value. Where the
settings live is in [docs/deploy.md](../deploy.md).

Never paste a secret into an issue, a commit, a chat or a log. Make new
ones on your own machine and put them straight into the setting.

## `AUTH_SECRET`

### What it does

Better Auth uses it for two things:

- It **signs the session cookie**. A cookie signed with another secret
  is not a session.
- It **encrypts every authenticator secret** in `auth_two_factor`. The app's
  own step-up check decrypts them with the same key
  (`src/server/auth/better-auth/second-factor.ts`).

Backup codes do not depend on it. They are hashes with a salt of their own.

The app derives one more key from it, under a label of its own: the
key that **encrypts the signing secret of every webhook endpoint**
(`src/server/integrations/secret-box.ts`).

### What a rotation does

- **Everyone is signed out**, at once, whichever way you rotate. Their
  session rows stay until they expire, and are of no use.
- **Authenticators stop working** if the old secret is simply
  replaced: a secret encrypted with the old value cannot be read with
  the new one. Each person would have to set up their authenticator
  app again, and until then they cannot pass a second factor, at
  sign-in or for step-up. **A backup code still signs them in**, and leads to
  setting the app up again. Nothing leaves their account for a day after it.
- **Webhooks stop going out** if the old secret is simply replaced.
  Each try fails with "The signing secret could not be read" and sends
  nothing. An admin gives each endpoint a new secret in
  `/ops/integrations`, and hands it to the receiver. The old secret no
  longer opens, so the rotation keeps no overlap whichever is chosen,
  and the next webhook is signed with the new secret alone. Deliveries
  that failed meanwhile can be sent again
  ([the runbook](stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing)).
  The app reads `AUTH_SECRET` itself for this key, so a rotation with
  versions (below), which keeps `AUTH_SECRET`, leaves webhooks working.

In the demo the second and third points do not matter for long: the
nightly reset empties the database, writes the personas' authenticator
secrets again with the new value, and gives the world's webhook
endpoint a new secret. With real people it matters a great deal, so a
real product rotates with versions (below).

### Steps, for the demo

1. Make a new secret: `openssl rand -base64 32`.
2. Set `AUTH_SECRET` to it in the Vercel project, for Production.
3. Redeploy.
4. Write the personas' authenticator secrets again with the new value:
   in GitHub, run the nightly reset workflow by hand, with force, or
   wait for the nightly run. Until then the demo page refuses the
   personas with an authenticator, with `DEMO_PERSONA_UNAVAILABLE`:
   they are not available until the demo starts fresh.
5. Keep no copy of the secret in a file, and run no script against the
   demo with it: the route does the work with the deployment's own
   ([docs/deploy.md](../deploy.md)).

### Steps, with real people

Better Auth reads versioned secrets from `BETTER_AUTH_SECRETS`, as
`<version>:<secret>` entries separated by commas, the current one
first. The first one encrypts and signs everything new. The others
only decrypt. What was encrypted before versions were used is decrypted
with the plain secret, `AUTH_SECRET`. The app does not read or check
this setting itself, so try it on a preview with a copy of the data
before production.

1. Make a new secret: `openssl rand -base64 32`.
2. The first time, set `BETTER_AUTH_SECRETS` to `1:<new secret>` and
   leave `AUTH_SECRET` as it is: it still opens everything encrypted
   so far. On a later rotation, put the new one first with the next
   version number, and keep the earlier ones after it.
3. Redeploy. Everyone signs in again. Authenticators keep working.
4. Drop an old version only once nothing is encrypted with it any more:
   when every person has set up their authenticator again since.

### Check

- Signed in before the rotation, a browser is now signed out.
- Sign in as a persona from `/demo` (or as a person with an
  authenticator), and make a withdrawal: the code is asked for and
  accepted.
- `GET /api/health` answers `{"status":"ok","database":"ok"}`.

## `CRON_SECRET`

### Where it lives

- In the Vercel project, for Production, and for Preview where the
  previews share the demo's database. The app checks it on the routes
  under `/api/cron`, and the platform's cron sends it by itself to the
  routes `vercel.json` schedules: the daily run and the nightly reset.
- In the GitHub repository, as the secret `CRON_SECRET`. The tick
  workflow and the fallback of the nightly reset send it.

Nothing else keeps it. The demo's scripts are for a database on this
machine, and take a made-up one of their own: the deployment's is never
given to a script.

### What a rotation does

Between changing the app's value and the repository's, scheduled calls
from GitHub are refused with 401 and run nothing. A missed tick is
picked up by the next one, so the order below keeps that gap to a few
minutes.

### Steps

1. Make a new secret: `openssl rand -hex 32`. It must be 16 or more
   printable characters, with no spaces: it travels in a header.
2. Set `CRON_SECRET` in the Vercel project, for Production, and
   redeploy.
3. As soon as the deployment is live, set the repository secret
   `CRON_SECRET` in the repository's settings, under the secrets of
   Actions, by pasting the same value. Keep no copy in a file.

### Check

- In GitHub, run the Tick workflow by hand. It passes and prints the
  counts of the run.
- A call without the secret is refused:

  ```bash
  curl --request POST --write-out '%{http_code}\n' \
    https://demo.example.org/api/cron/tick
  ```

  answers `401`.

- The next day, the daily run shows in the project's cron log with a
  status of 200.

## The database password

### Where it lives

The password of the database role is part of both connection strings:
`DATABASE_URL`, through the pooler, and `DATABASE_URL_UNPOOLED`,
direct. Both are in the Vercel project, and nowhere else.

### What a rotation does

Once the password is reset, the deployment cannot open a new
connection until it is redeployed with the new strings. Requests fail
with 503 `SERVICE_UNAVAILABLE` in between. For the demo that is a
minute or two. A real product avoids the gap with a second role
(below).

### Steps, for the demo

1. In the database's console, reset the password of the role the app
   uses.
2. Copy the two new connection strings, pooled and direct, into
   `DATABASE_URL` and `DATABASE_URL_UNPOOLED` in the Vercel project,
   for Production, and for Preview if previews use the same database.
3. Redeploy.

### Steps, with no gap

1. Make a second role that can log in, and make it a member of the role
   that owns the tables (`GRANT <owner role> TO <new role>`). A role
   with only the same rights could read and write, and could not run
   the next migration on tables it does not own.
2. Point `DATABASE_URL` and `DATABASE_URL_UNPOOLED` at the new role and
   redeploy.
3. Once the old deployment has stopped serving, remove the old role,
   or reset its password and keep it for the next rotation.

### Check

- `GET /api/health` answers `{"status":"ok","database":"ok"}`.
- `GET /api/version` names the commit of the new deployment.
- In GitHub, run the Tick workflow by hand: it passes.
- With `MIGRATE_ON_DEPLOY` on, the build log of the redeploy says
  `deploy:migrate: migrations are up to date.`
