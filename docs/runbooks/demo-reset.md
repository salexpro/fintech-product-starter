# Runbook: the nightly reset of the demo

Use this when you want to know whether the public demo was reset last
night, to reset it now, when a reset failed, or to set up a demo
database from nothing.

The reset empties the demo database and builds the demo world again, in
one transaction (`resetDemo` in `src/server/demo/reset.ts`). What the
world holds is in [docs/demo.md](../demo.md#the-demo-world-and-its-reset).
It runs only with demo mode on and on a database marked as the demo's,
and a failure at any step leaves the old world as it was.

Two things call it, both with `CRON_SECRET`:

- **The platform's cron**, once a night: `GET /api/cron/demo-reset` at
  `0 4 * * *` in `vercel.json`. On the free plan the platform starts it
  some time between 04:00 and 04:59 UTC, and it does not retry a run
  that failed.
- **The fallback workflow**, `.github/workflows/demo-reset.yml`, at
  05:30 UTC: `POST /api/cron/demo-reset`. The route skips when the world
  was built less than 20 hours ago, so on a night the platform's cron
  ran, this changes nothing.

## 1. Did last night's reset run?

Each of these answers it. Start with the first.

- **The route itself.** A call without `force` changes nothing when the
  world is fresh, and says when it was built:

  ```bash
  printf 'Authorization: Bearer %s\n' "$CRON_SECRET" |
    curl --header @- --request POST \
      https://fintech-starter.salex.pro/api/cron/demo-reset
  ```

  ```json
  {
    "status": "skipped",
    "epoch": 41,
    "builtAt": "2026-12-03T04:21:07.512Z",
    "durationMs": null,
    "detail": "Skipped: the world was built less than 20 hours ago. Send force=true to reset it anyway."
  }
  ```

  A `builtAt` from last night means it ran. An older one means it did
  not, and this call has just reset the demo, with `"status": "reset"`.
  Use it when you want that; otherwise read the record below instead.

- **The record.** `demo_meta` holds the epoch, one more after each
  reset, and when the last one finished:

  ```sql
  SELECT epoch, seeded_at, reset_at FROM demo_meta;
  ```

- **The platform's log.** The project's Cron Jobs tab, under Schedules,
  has View Logs for `/api/cron/demo-reset`. A good night shows one 200.
- **The workflow.** Its run on the Actions tab says `reset` or `skipped`
  in its summary. A red run is a failure (section 3).

A reset logs nothing when it works. Any error line from it is worth
reading (section 3).

## 2. Reset it now

Any one of these. Each is the same reset, and two at once run one after
the other.

- **From the repository:** Actions, "Demo reset", "Run workflow", with
  "force" ticked.
- **From a terminal, through the deployment:**

  ```bash
  printf 'Authorization: Bearer %s\n' "$CRON_SECRET" |
    curl --header @- --request POST \
      "https://fintech-starter.salex.pro/api/cron/demo-reset?force=true"
  ```

  The route allows six calls an hour. A reset takes a few seconds.

- **From a machine that reaches the database**, with the demo's
  settings (`DEMO_MODE=on`, `DATABASE_URL`, `CRON_SECRET`,
  `AUTH_SECRET`) in the environment:

  ```bash
  pnpm demo:reset
  ```

  It resets whatever the age of the world, and refuses outside demo
  mode and on a database that is not marked as the demo's. Give it the
  deployment's own `AUTH_SECRET`: the personas' authenticator secrets
  are encrypted with it. Outside production a script that has none
  uses the local one, and the deployment then cannot read them, so the
  personas cannot verify until the next reset through the route. The
  route always has the right one, which makes it the better choice.

Everyone signed in to the demo is signed out by a reset, and the
temporary visitors are gone with everything they did. The demo page
says the demo starts fresh every night.

## 3. When a reset fails

Nothing is half done: the reset is one transaction, so the demo keeps
the world it had, and visitors notice nothing but an older world. Find
the cause, fix it, then reset by hand (section 2).

What the route answers says where to look:

| Answer                         | Cause                                                                   | What to do                                                                                                                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 404 `NOT_FOUND`                | Demo mode is off on the deployment                                      | Set `DEMO_MODE` to `on` for the build and the app, and deploy again                                                                                                                                       |
| 401 `UNAUTHENTICATED`          | The secret sent is not the deployment's                                 | Make the repository secret `CRON_SECRET` the deployment's value. The platform sends its own                                                                                                               |
| 503 `CRON_NOT_CONFIGURED`      | The deployment has no `CRON_SECRET`                                     | Set it, and deploy again                                                                                                                                                                                  |
| 503 `DATABASE_NOT_CONFIGURED`  | The deployment has no `DATABASE_URL`                                    | Set it, and deploy again                                                                                                                                                                                  |
| 409 `DEMO_DATABASE_NOT_MARKED` | `DATABASE_URL` points at a database that is not the demo's              | Check the setting. Never mark a database by hand: a marked database is emptied every night. To set one up, see section 4                                                                                  |
| 429 `RATE_LIMITED`             | More than six calls in an hour                                          | Wait for the time in `Retry-After`                                                                                                                                                                        |
| 500 `INTERNAL_ERROR`           | The reset threw. The log line `api.error` with the request id says what | See below                                                                                                                                                                                                 |
| 504, or no answer              | The function ran past its 60 seconds                                    | The database is slow or far away. The transaction rolled back when the function stopped. Check the database's region and load, then try again. `pnpm demo:reset` from near the database has no such limit |

For a 500, the error in the log is one of these:

- **`lock timeout` (code `55P03`).** The reset waits 15 seconds for a
  table a request is using, and gives up after that. Something held a
  table that long: look for a stuck request or a session left open in
  a database tool. Try again.
- **`deadlock detected` (code `40P01`).** A request and the reset took
  the same tables in the opposite order, and the database stopped the
  reset. It is rare and harmless. Try again.
- **`The demo world did not come out as planned.`** The world was built
  and did not pass its own check (`src/server/demo/world/check.ts`),
  so nothing was kept. The message lists every difference. It follows
  a change to a flow, a mock or a setting, such as
  `BANK_RETURN_WINDOW_HOURS=0`, which stops the late return one of the
  stories needs. Reproduce it with
  `pnpm test:integration src/server/demo`, then fix the flow or the
  world's plan.
- **`Background work failed while the demo world was built.`** A
  handler or a sweeper threw while the world was built. The log lines
  just before it say which.

## 4. Set up a demo database from nothing

Settings are named here, never given. Where each one goes is in
[docs/deploy.md](../deploy.md).

1. **Create a database** at the hosting provider. Keep its pooled
   connection string for the app and its direct one for migrations and
   scripts.
2. **Migrate it:** `pnpm db:migrate`, with `DATABASE_URL` set to the
   direct connection string.
3. **Set it up as the demo's:** `pnpm demo:seed`, with the demo's
   settings: `DEMO_MODE=on`, `DATABASE_URL`, `CRON_SECRET` and
   `AUTH_SECRET`, the deployment's own (section 2 says why). It
   refuses a database that holds anyone but the demo personas. It writes the reference data and the personas, marks the
   database as the demo's (`demo_meta`, epoch 1), and then builds the
   world. It prints:

   ```text
   Reference data and the five demo personas are in place.
   This is the demo database, set up 2026-12-03T10:12:44.081Z, epoch 1.
   The demo world is built.
   ```

   If the database is marked and building the world then fails, run
   `pnpm demo:seed` again: on a marked database it builds a world that
   is missing, and leaves one that is there. `pnpm demo:reset` works
   too.

4. **Point the deployment at it:** set `DATABASE_URL` to the pooled
   connection string, and deploy.
5. **Turn the nightly reset on.** The deployment needs `CRON_SECRET`;
   the platform's cron sends it. For the fallback workflow, set the
   repository secret `CRON_SECRET` to the same value, and the
   repository variables `SITE_URL` to the demo's address and
   `DEMO_MODE` to `on`.
6. **Check it.** `GET /api/version` answers `"demo": true`. A call to
   the reset route without `force` answers `"status": "skipped"`, with
   epoch 1 and the time the world was built.
