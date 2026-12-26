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
- **The fallback workflow**, `.github/workflows/demo-reset.yml`, due at
  05:30 UTC: `POST /api/cron/demo-reset`. GitHub often starts it hours
  late. The route skips when the world was built since the night began at
  03:00 UTC, so on a night the platform's cron ran, this changes nothing,
  whenever it comes.

A deployment that is not the demo answers the nightly call with 404.
Remove the entry from `vercel.json` on such a deployment.

## 1. Did last night's reset run?

Each of these answers it. Start with the first.

- **The workflow, run by hand without force.** The route changes
  nothing when the night has had its reset. The run's log shows the
  route's sentence, and its summary says "Demo reset: skipped":

  ```text
  Skipped: the world was built since the night began at 03:00 UTC. Send force=true to reset it anyway.
  ```

  When the reset did not run, this runs it, with "Demo reset: reset". To
  look without changing anything, read the record below instead.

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
  "force" ticked. Do this right after a deploy that changes the demo's
  world ([why](../demo.md#after-a-deploy-that-changes-the-world)).
- **Or wait:** the platform's own call that night resets it. The workflow
  is there for a night without it, due at 05:30 UTC and often hours late.

The route allows six calls an hour. A reset takes a few seconds. No
call is made from a laptop: the deployment and GitHub hold the secret.

Everyone signed in to the demo is signed out by a reset, and the
temporary visitors are gone with everything they did. The demo page
says the demo starts fresh every night.

`pnpm demo:reset` runs the same reset on a database on this machine,
never on the deployment's: the route and the workflow reset that one
with its own secrets, so neither its `AUTH_SECRET` nor its connection
string is ever on a laptop. The script takes the settings of the local
demo database it resets, `DEMO_MODE=on`, `DATABASE_URL`, `CRON_SECRET`
and `AUTH_SECRET`, from the shell that set it up, as
[docs/demo.md](../demo.md#setting-up-and-by-hand) shows, and never from
`.env.local`.

It refuses without its own `AUTH_SECRET` or with the public development
one, and it refuses one that cannot read the personas' authenticator
secrets in the database: that database was set up with another one.
Reset it with the settings it was set up with, or start again from an
empty database.

## 3. When a reset fails

Nothing is half done: the reset is one transaction, so the demo keeps
the world it had, and visitors notice nothing but an older world. Find
the cause, fix it, then reset by hand (section 2).

What the route answers says where to look:

| Answer                         | Cause                                                                                                                                                          | What to do                                                                                                                                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 404 `NOT_FOUND`                | Demo mode is off on the deployment                                                                                                                             | Set `DEMO_MODE` to `on` for the build and the app, and deploy again                                                                                                                                                         |
| 401 `UNAUTHENTICATED`          | The secret sent is not the deployment's                                                                                                                        | Make the repository secret `CRON_SECRET` the deployment's value. The platform sends its own                                                                                                                                 |
| 503 `CRON_NOT_CONFIGURED`      | The deployment has no `CRON_SECRET`                                                                                                                            | Set it, and deploy again                                                                                                                                                                                                    |
| 503 `DATABASE_NOT_CONFIGURED`  | The deployment has no `DATABASE_URL`                                                                                                                           | Set it, and deploy again                                                                                                                                                                                                    |
| 409 `DEMO_DATABASE_NOT_MARKED` | `DATABASE_URL` points at a database that is not the demo's and holds other people, or at one marked as the demo's that now holds someone the demo did not make | Check the setting. The detail names the tables that hold them. Use a new, empty database for the demo (section 4). A marked one that serves people now is not the demo's: delete its `demo_meta` row and turn demo mode off |
| 409 `DEMO_RESET_RUNNING`       | Another reset held the demo for longer than 15 seconds                                                                                                         | Wait a minute and call again: a call without `force` then skips if the other one finished                                                                                                                                   |
| 429 `RATE_LIMITED`             | More than six calls in an hour                                                                                                                                 | Wait for the time in `Retry-After`                                                                                                                                                                                          |
| 500 `INTERNAL_ERROR`           | The reset threw. The log line `api.error` with the request id says what. One that ran past its 50 seconds can end so too                                       | See below                                                                                                                                                                                                                   |
| 503 `SERVICE_UNAVAILABLE`      | The database could not be reached, a statement ran past its 45 seconds (code `57014`), or the reset past its 50 in all (`25P04`)                               | Check the database's state and load, then try again                                                                                                                                                                         |
| 504, or no answer              | The function ran past its 60 seconds                                                                                                                           | The database is slow or far away. Check its region and load, then try again. The reset's transaction ends on its own: read below how, and that it holds nothing                                                             |

A reset that stops half way, because its function was stopped or
frozen, holds every table until its transaction ends. The transaction
bounds itself, for itself alone: the database ends it after 30 seconds
without a statement from the function, and after 50 seconds in all on
Postgres 17, and rolls it back. The demo then has its old world, and
requests that waited behind the reset go on.

For a 500, the error in the log is one of these:

- **`lock timeout` (code `55P03`).** The reset needs every table to
  itself, and waits for them for 15 seconds in all. First it waits for the
  writes that are under way. For another table that is in use it waits half a
  second, lets go of all it has, so that requests can end, and begins again.
  Something held a table all that time: look for a stuck request or a
  session left open in a database tool. A crowd that writes without a pause
  can do it too. Try again, when the crowd is gone.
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
  just before it say which. `An outbox event failed` and `The watch failed`
  are the same for one part of that work.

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
3. **Set the repository's settings**, before the workflow runs: the
   secret `CRON_SECRET`, the deployment's value, and the variables
   `SITE_URL`, the demo's address, and `DEMO_MODE`, `on`. Without the
   variables the workflow is skipped, and without the secret it says
   "CRON_SECRET is not set. Nothing to call." and passes, having built
   nothing.
4. **Make one call to the route**, with `force`: the fallback workflow
   by hand with "force" ticked, as in section 2. On a database that is
   not marked yet and holds nobody but the demo personas, it marks the
   database as the demo's (`demo_meta`, epoch 1), writes the reference
   data and the personas, and builds the world, in one transaction. The
   run's log shows the route's sentence, and its summary says
   "Demo reset: built":

   ```text
   The database was set up as the demo, and its world built. This is world 1.
   ```

   A database that holds anyone else is refused with 409
   `DEMO_DATABASE_NOT_MARKED`, the run fails with the route's answer,
   and nothing in the database changes. Left alone, the platform's cron
   makes the same first build that night.

5. **Check it.** `GET /api/version` answers `"demo": true`. A second
   run of the workflow without `force` says "Demo reset: skipped" in
   its summary.

`pnpm demo:seed` does the same first build on a database on this
machine, with the settings given for that one command (section 2). If
building the world fails after it marked the database, run it again: on
a marked database it builds a world that is missing, and leaves one
that is there.
