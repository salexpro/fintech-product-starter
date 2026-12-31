# Runbook: rotating a secret

After a leak, when someone who knew it leaves, or on a schedule. A new setting counts
only once the deployment is built again, so every rotation ends with a redeploy. Make
secrets on your own machine and paste them straight into the setting, never into an
issue, a chat or a file.

## `AUTH_SECRET`

This is the dangerous one. It signs session cookies, encrypts every authenticator
secret, and is the root of the key that encrypts webhook signing secrets.

**If you simply replace it:** everyone is signed out, every authenticator app stops
working, and every webhook fails with "The signing secret could not be read". Customers
need a backup code to get in, and then their money is on hold for a day. With real
people, rotate with versions.

### With real people

Better Auth reads versioned secrets from `BETTER_AUTH_SECRETS`, as `<version>:<secret>`
separated by commas. The first one encrypts and signs, the others only decrypt. The
app does not validate this setting, so try it on a preview with a copy of the data.

1. `openssl rand -base64 32`
2. First rotation: set `BETTER_AUTH_SECRETS` to `1:<new secret>` and leave
   `AUTH_SECRET` alone. It still opens everything encrypted so far. Later rotations:
   put the new one in front with the next number and keep the rest.
3. Redeploy. Everyone signs in again. Authenticators and webhooks keep working.
4. Drop an old version only when everyone has set up their authenticator since.

If `AUTH_SECRET` itself leaked, this is not enough: whoever has it and a copy of the
database can still read the authenticator secrets it encrypted, and the webhook secrets
always depend on it. Then replace it, and give each webhook endpoint a new secret on
`/ops/integrations`, which you hand to its receiver. There is no overlap, because the
old secret can no longer be read. Then
[send again](stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing) what
failed.

### In the demo

1. `openssl rand -base64 32`, set it as `AUTH_SECRET` for Production, redeploy.
2. Run the nightly reset workflow by hand, with force. Until then the personas with an
   authenticator are refused with `DEMO_PERSONA_UNAVAILABLE`.

### Check

An old session is signed out. Someone with an authenticator can sign in and pass the
code for a withdrawal.

## `CRON_SECRET`

It lives in two places: the deployment (Production, and Preview if previews share the
database) and wherever your scheduler keeps it. In this repository that is the GitHub
secret `CRON_SECRET`. The host's own cron sends it by itself.

Between the two changes, scheduled calls get 401. A missed run is picked up by the next.

1. `openssl rand -hex 32`. It travels in a header, so no spaces, and at least 16
   characters.
2. Set it in the deployment and redeploy.
3. Once that is live, set the same value in the scheduler.

**Check:** run the Tick workflow by hand, it prints the counts. A `POST` to
`/api/cron/tick` without the header answers 401. The next day the daily run shows 200
in the host's cron log.

## The database password

Part of both `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct). Change both
or migrations fail on the next deploy.

**Quick, with a gap:** reset the password in the database's console, set both strings,
redeploy. Until the new deployment is live, requests fail with 503. That is a minute
or two.

**Without a gap:**

1. Make a second login role and make it a member of the owner:
   `GRANT <owner role> TO <new role>`. Equal rights on the tables are not enough, since
   only the owner can run the next migration.
2. Point both strings at it and redeploy.
3. Once the old deployment has stopped serving, drop the old role, or reset its password
   and keep it for the next rotation.

**Check:** `/api/health` answers `"database":"ok"`, `/api/version` names the new commit,
and with `MIGRATE_ON_DEPLOY` on, the build log says that migrations are up to date.

## The others

- **An API key or a webhook signing secret** is rotated in the console, with an overlap
  ([rotation](../integrations.md#rotation)).
- **`ALERT_WEBHOOK_URL` and `HEARTBEAT_URL`** are secrets too. Anyone who has them can
  post fake alerts, or keep the watcher calm while the app is down. Make a new address at
  the service, set it, redeploy.
