# Runbook: an alert came

Open the link, press **I'm on it**, and say so in the chat too. The alert says what
is wrong and links to the screen for it. This is what the screen cannot tell you
([how alerts work](../alerts.md)).

An alert ends by itself, 10 to 45 minutes after the cause is gone. Keep `/ops/alerts`
open to speed that up. If it does not end, it is not fixed.

## Background work is stopped

Someone turned on the emergency stop or paused a type of event. `/ops/outbox` says
who and when, the audit log says why. Ask them before you turn it off. Everything
that waited then runs in order
([the stop](stuck-background-work.md#2-the-emergency-stop)).

## A job fails

Search the log for `work.sweeper.failed` with the job's name.

1. Did it start with a release? Revert the commit, keep its migrations, and deploy.
   Use the host's instant rollback only if the release had no migration
   ([why](../deploy.md#rolling-back)).
2. `ledger.tigerbeetle` has [its own runbook](tigerbeetle.md).
3. Otherwise search the code for the job's name.

A provider outage does not look like this. That shows as retried events.

## Background work does not get to everything

Something has been due for an hour. Look at the oldest unfinished events in
`/ops/outbox`:

- **One in processing that started an hour ago:** its worker hangs and holds the
  event through its database connection. End the connection whose transaction began
  at that time. Leave the others alone.

  ```sql
  SELECT pid, state, xact_start FROM pg_stat_activity
   WHERE xact_start < now() - interval '30 minutes' ORDER BY xact_start;
  SELECT pg_terminate_backend(<pid>);
  ```

- **All of one type:** this release has no handler for it. Someone renamed or removed
  it while events were waiting. Bring it back until they are done.
- **All kinds:** too little time for too much work. Call `/api/cron/tick` more often.

## The scheduled job does not run

Customers may not notice, since each write starts a short run of its own. On a quiet
night nothing moves.

1. Look at your scheduler and its last run. GitHub's is hours late at times, and stops
   after 60 days without activity in the repository.
   [Use another one](../deploy.md#the-tick-has-to-keep-its-times).
2. 401 means the secret was changed in one place only. 503 means there is none
   (`CRON_NOT_CONFIGURED`) or the database is down.
3. Runs that start and never end were killed at the function's time limit.

## A flow has stopped

First look in `/ops/outbox` for pending events with many attempts. Nobody is alerted
about those until the last try. If there are none:

1. **A bank or exchange holiday,** or the bank moved its file to another hour? Take the
   alert and wait. After a move of more than three hours the check is blind for three
   to four weeks, so look at that flow daily.
2. **The provider?** Check its status page, or call.
3. **No new requests at all?** Then customers cannot send them. Try it yourself, and
   look at the last release.
4. **All stuck in one state?** Look for the event type of the next step in
   `/ops/outbox`.

If you dropped the product for good, remove its flow from `FLOWS` in
`src/domain/alerts/checks.ts`. The type checker finds the rest.

## The ledger does not add up

The app cannot cause this. Something went around it: SQL typed by hand, a restored
backup, a missing trigger. If money could leave because of it, turn on the
[emergency stop](stuck-background-work.md#2-the-emergency-stop). Get an engineer.

The entries are the truth. A balance that disagrees has to be set to the sum of its
entries by hand, because a journal would move both by the same amount. Customers keep
locking money meanwhile, so do it in one transaction: `SELECT ... FOR UPDATE` on the
balance, add up the entries, write the sum. If the entries are wrong, fix the balance
first and post a reversing journal after that.

The alert ends after the next scheduled run that adds up the ledger.

## The ledger does not answer, or the two databases differ

TigerBeetle only. See [its runbook](tigerbeetle.md).

## The ledger has not been added up

The daily check gave up because one read took more than five seconds
(`alerts.ledger.not_proven` in the log). **Check again** on `/ops/ledger` has more time
and tells you whether the ledger is right, but does not end the alert. If this
returns, the ledger has outgrown the check, and an engineer has to build one that
starts from a daily sum.

## Something waits for a decision

The page of the record says what to do. Behind it are
[stuck background work](stuck-background-work.md) and
[reconciliation](reconciliation.md).

## Messages do not get out

| Code                   | Usually                                            |
| ---------------------- | -------------------------------------------------- |
| `HTTP_404`, `HTTP_403` | The chat webhook was revoked. Make a new one       |
| `HTTP_429`             | Rate limited. It passes                            |
| `HTTP_5xx`, `TIMEOUT`  | The chat is down. It passes                        |
| `NAME_NOT_FOUND`       | Wrong address                                      |
| `ADDRESS_REFUSED`      | The address is in a private network                |
| `TLS`, `CONNECTION`    | Something between the app and the chat blocks them |

Set the new address in `ALERT_WEBHOOK_URL` and deploy. Waiting messages go out within
15 minutes.

## The watcher outside says the calls stopped

In this order:

1. The app or its database is down. Ask `/api/health`.
2. [The schedule does not run](#the-scheduled-job-does-not-run).
3. [Messages do not get out](#messages-do-not-get-out).
4. The watch fails: `work.alerts.failed` in the log.
5. The call itself fails: `alerts.heartbeat.failed`.
