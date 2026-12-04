# Runbook: the nightly reset of the demo

Use this when you want to know whether the public demo was reset last
night, to reset it now, when a reset failed, or to set up a demo
database from nothing.

The reset empties the demo database and builds the demo world again, in
one transaction (`resetDemo` in `src/server/demo/reset.ts`). What the
world holds is in [docs/demo.md](../demo.md#the-demo-world-and-its-reset).
It runs only with demo mode on. On a database that is not marked as the
demo's yet and holds nobody but the demo personas, it marks it and
builds its first world; it refuses any other. A failure at any step
leaves the old world as it was.

Two things call it, both with `CRON_SECRET`:

- **The platform's cron**, once a night: `GET /api/cron/demo-reset` at
  `0 4 * * *` in `vercel.json`. On the free plan the platform starts it
  some time between 04:00 and 04:59 UTC, and it does not retry a run
  that failed.
- **The fallback workflow**, `.github/workflows/demo-reset.yml`, at
  05:30 UTC: `POST /api/cron/demo-reset`. The route skips when the world
  was built less than 6 hours ago, so on a night the platform's cron
  ran, this changes nothing.

A deployment that is not the demo answers the nightly call with 404.
Remove the entry from `vercel.json` on such a deployment.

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
    "detail": "Skipped: the world was built less than 6 hours ago. Send force=true to reset it anyway."
  }
  ```

  A `builtAt` from last night that is less than 6 hours old means it
  ran. Later in the day the call finds the world older than that, and
  resets it, with `"status": "reset"`: use it when you want that, and
  otherwise read the record below instead.

- **The record.** `demo_meta` holds the epoch, one more after each
  reset, and when the last one finished:

  ```sql
  SELECT epoch, seeded_at, reset_at FROM demo_meta;
  ```

- **The platform's log.** The project's Cron Jobs tab, under Schedules,
  has View Logs for `/api/cron/demo-reset`. A good night shows one 200.
- **The workflow.** Its run on the Actions tab says `reset`, `built` or
  `skipped` in its summary. A red run is a failure (section 3).

A reset logs nothing when it works. Any error line from it is worth
reading (section 3).

## 2. Reset it now

Through the deployment, which has the right settings, in either of
these ways. Two resets at once run one after the other.

- **From the repository:** Actions, "Demo reset", "Run workflow", with
  "force" ticked.
- **From a terminal:**

  ```bash
  printf 'Authorization: Bearer %s\n' "$CRON_SECRET" |
    curl --header @- --request POST \
      "https://fintech-starter.salex.pro/api/cron/demo-reset?force=true"
  ```

  The route allows six calls an hour. A reset takes a few seconds.

Everyone signed in to the demo is signed out by a reset, and the
temporary visitors are gone with everything they did. The demo page
says the demo starts fresh every night.

`pnpm demo:reset` runs the same reset from a machine that reaches the
database. It is for a local database, and a fallback for when the
deployment cannot run it. It needs the demo's settings, `DEMO_MODE=on`,
`DATABASE_URL`, `CRON_SECRET` and `AUTH_SECRET`, given on the command
line for that one command and never kept in `.env.local`:

```bash
DEMO_MODE=on DATABASE_URL=... CRON_SECRET=... AUTH_SECRET=... pnpm demo:reset
```

It refuses without its own `AUTH_SECRET` or with the public development
one, and it refuses one that cannot read the personas' authenticator
secrets in the database. A script with another secret would write them
in a form the deployment cannot read, and the personas could not pass a
step-up on the demo. If the deployment's own secret is refused too, a
script with another one has written them already: reset through the
route, which writes them again with the deployment's secret.

## 3. When a reset fails

Nothing is half done: the reset is one transaction, so the demo keeps
the world it had, and visitors notice nothing but an older world. Find
the cause, fix it, then reset by hand (section 2).

What the route answers says where to look:

| Answer                         | Cause                                                                                    | What to do                                                                                                                                                      |
| ------------------------------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 404 `NOT_FOUND`                | Demo mode is off on the deployment                                                       | Set `DEMO_MODE` to `on` for the build and the app, and deploy again                                                                                             |
| 401 `UNAUTHENTICATED`          | The secret sent is not the deployment's                                                  | Make the repository secret `CRON_SECRET` the deployment's value. The platform sends its own                                                                     |
| 503 `CRON_NOT_CONFIGURED`      | The deployment has no `CRON_SECRET`                                                      | Set it, and deploy again                                                                                                                                        |
| 503 `DATABASE_NOT_CONFIGURED`  | The deployment has no `DATABASE_URL`                                                     | Set it, and deploy again                                                                                                                                        |
| 409 `DEMO_DATABASE_NOT_MARKED` | `DATABASE_URL` points at a database that is not the demo's and holds other people        | Check the setting. The detail names the tables that hold them. Use a new, empty database for the demo (section 4)                                               |
| 409 `DEMO_RESET_RUNNING`       | Another reset held the demo for longer than 15 seconds                                   | Wait a minute and call again: a call without `force` then skips if the other one finished                                                                       |
| 429 `RATE_LIMITED`             | More than six calls in an hour                                                           | Wait for the time in `Retry-After`                                                                                                                              |
| 500 `INTERNAL_ERROR`           | The reset threw. The log line `api.error` with the request id says what                  | See below                                                                                                                                                       |
| 503 `SERVICE_UNAVAILABLE`      | The database could not be reached, or a statement ran past its 45 seconds (code `57014`) | Check the database's state and load, then try again                                                                                                             |
| 504, or no answer              | The function ran past its 60 seconds                                                     | The database is slow or far away. Check its region and load, then try again. The reset's transaction ends on its own: read below how, and that it holds nothing |

A reset that stops half way, because its function was stopped or
frozen, holds every table until its transaction ends. The transaction
bounds itself, for itself alone: the database ends it after 30 seconds
without a statement from the function, and after 50 seconds in all on
Postgres 17, and rolls it back. The demo then has its old world, and
requests that waited behind the reset go on.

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

## 4. Set up a demo from nothing

The deployment sets up its own database: no secret and no connection
string has to leave it. Settings are named here, never given. Where each
one goes is in [docs/deploy.md](../deploy.md).

1. **Create a database** at the hosting provider, new and empty.
2. **Deploy** with demo mode on and the database migrated, as
   docs/deploy.md says: `DEMO_MODE=on` for the build and the app,
   `DATABASE_URL`, `CRON_SECRET`, `AUTH_SECRET` and
   `NEXT_PUBLIC_SITE_URL`. In demo mode the app refuses to start
   without `DATABASE_URL`, `CRON_SECRET` or its own `AUTH_SECRET`.
3. **Make one call to the route**, with `force`: from a terminal as in
   section 2, or the fallback workflow by hand with "force" ticked. On
   a database that is not marked yet and holds nobody but the demo
   personas, it marks the database as the demo's (`demo_meta`, epoch
   1), writes the reference data and the personas, and builds the
   world, in one transaction:

   ```json
   {
     "status": "built",
     "epoch": 1,
     "builtAt": "2026-12-03T10:12:44.081Z",
     "durationMs": 1842,
     "detail": "The database was set up as the demo, and its world built. This is world 1."
   }
   ```

   A database that holds anyone else is refused with 409
   `DEMO_DATABASE_NOT_MARKED`, and nothing in it changes. Left alone,
   the platform's cron makes the same first build that night.

4. **Turn the fallback on.** Set the repository secret `CRON_SECRET` to
   the deployment's value, and the repository variables `SITE_URL` to
   the demo's address and `DEMO_MODE` to `on`.
5. **Check it.** `GET /api/version` answers `"demo": true`. A second
   call to the route without `force` answers `"status": "skipped"`,
   with epoch 1 and the time the world was built.

`pnpm demo:seed` does the same first build from a machine that reaches
the database, for a local database, or as a fallback with the settings
given for that one command (section 2). If building the world fails
after it marked the database, run it again: on a marked database it
builds a world that is missing, and leaves one that is there.
