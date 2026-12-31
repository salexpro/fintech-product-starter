# Runbook: the nightly reset of the demo

`/api/cron/demo-reset` empties the demo's database and builds its world again,
in one transaction. When it fails, the old world stays and nothing is half done.
Vercel calls it between 04:00 and 04:59 UTC and does not retry. The "Demo reset"
workflow follows at 05:30, often hours late, and skips when that night already
had its reset.

## Did it run?

Run the "Demo reset" workflow by hand, without "force". It says "skipped" when
the night had its reset, and otherwise resets now. To look without touching
anything:

```sql
SELECT epoch, seeded_at, reset_at FROM demo_meta;
```

## Reset it now

In the repository's Actions, run "Demo reset" with "force" ticked. Do this after
every deploy that changes the demo's world, or the new code runs on old records
until the night. It signs every visitor out. The route takes six calls an hour.

Do not run `pnpm demo:reset` against the deployment. It is
[for a local database](../demo.md#on-your-machine).

## When a reset fails

| Answer                         | What to do                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 404 `NOT_FOUND`                | Demo mode is off. Set `DEMO_MODE=on` for the build and the app, and redeploy                                                                                 |
| 401 `UNAUTHENTICATED`          | The repository's `CRON_SECRET` is not the deployment's                                                                                                       |
| 503 `CRON_NOT_CONFIGURED`      | Set `CRON_SECRET` on the deployment, and redeploy                                                                                                            |
| 503 `DATABASE_NOT_CONFIGURED`  | Set `DATABASE_URL`, and redeploy                                                                                                                             |
| 409 `DEMO_DATABASE_NOT_MARKED` | **Stop.** The database holds people the demo did not make. Is `DATABASE_URL` right? If they are customers, turn demo mode off and delete the `demo_meta` row |
| 409 `DEMO_RESET_RUNNING`       | Another reset is under way. Wait a minute, and call without "force"                                                                                          |
| 429 `RATE_LIMITED`             | Wait for `Retry-After`                                                                                                                                       |
| 503 `SERVICE_UNAVAILABLE`      | The database did not answer, or a limit ran out: `57014` for one statement (45 s), `25P04` for the whole (50 s). Look at its load, try again                 |
| 504, or no answer              | The function hit its 60 seconds. The database is slow or in another region. It ends the transaction by itself within 50 seconds                              |
| 500 `INTERNAL_ERROR`           | Find `api.error` with the request id in the log, then see below                                                                                              |

What the log says for a 500:

- **`lock timeout` (`55P03`).** Something held a table for 15 seconds: a stuck
  request, or a session left open in a database tool. Close it and try again.
- **`The demo world did not come out as planned.`** The message lists the
  differences. A change to a flow, a mock or a setting did it, such as
  `BANK_RETURN_WINDOW_HOURS=0`. Reproduce it with
  `pnpm test:integration src/server/demo`, then fix the flow or the plan in
  `src/server/demo/world`.
- **`Background work failed while the demo world was built.`** A handler or a
  sweeper threw. The lines just before name it.

To set up a demo from nothing, see
[deploying](../deploy.md#5-one-call-to-the-reset-route).
