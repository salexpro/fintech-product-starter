# Runbook: an alert came

Open the link in the message, `/ops/alerts`, and press **I'm on it**. Only that
page shows it, so say it in the chat as well. Each alert says what is wrong and
what to do, and links to the screen to do it on. This page is for what the
screen cannot say. [How alerts work](../alerts.md).

Under "Needs attention" the home of the console has the same: an alert by its
title, and one about a queue as the line of that queue, with how many wait.

An alert does not end at once. The app has to look and find the problem gone,
and look again ten minutes later. With `/ops/alerts` open that takes up to 20
minutes, since the page keeps the app looking. With nobody there and a run every
15 minutes it can take three quarters of an hour. If it does not end, the problem
is still there.

## Background work is stopped

Somebody turned on the emergency stop, or paused a type of event. The switch in
`/ops/outbox` says who and when. The reason is in the audit log, `/ops/audit`,
which an admin or an auditor can open. Ask the person who turned it on before you
turn it off: the reason may not be over.

After it is off, everything that waited runs in its order. A long queue takes a
few runs. [More on the stop](stuck-background-work.md#2-the-emergency-stop).

## A job fails

One of the jobs that move on what is due throws again and again. Search the log
for `work.sweeper.failed` with its name: the line has the error, the cause first,
and where it was thrown. It does not name the record.

1. Did it begin with a release? Revert the commit at fault, keep its migrations
   and deploy that. An instant rollback is safe only when the release brought no
   migration ([why](../deploy.md#rolling-back)).
2. Is it `ledger.tigerbeetle`? Go to [its runbook](tigerbeetle.md).
3. Otherwise search the code for the name, and look at what it reads.

A provider that is down does not make a job fail. It shows as events that are
tried again, in `/ops/outbox`. For the bank's statements it shows in
`/ops/reconciliation`.

## Background work does not get to everything

A step has been due for an hour, and the runs since did not get to it. Open
`/ops/outbox` and look at the oldest events that are not done.

- **One that is being processed**, and whose page says that its run started an
  hour ago: its worker stands still, and keeps the event with its connection to
  the database. Find the connection whose transaction began at that time, and end
  it. The next run takes the event again. Every other one in this state is under
  way: leave it alone.

  ```sql
  SELECT pid, state, xact_start FROM pg_stat_activity
   WHERE xact_start < now() - interval '30 minutes'
   ORDER BY xact_start;
  SELECT pg_terminate_backend(<pid>);
  ```

- **All of one type:** no handler of this release takes it. The type was given
  another name, or its handler was taken out, while events of it still waited.
  Bring the handler back until they are done.
- **All kinds:** the runs have too little time for all there is. Call
  `/api/cron/tick` more often, or by hand a few times until the queue is short.
  A run that answers with `"outOfTime": true` again and again says the same.

## The scheduled job does not run

Customers may not notice: a request still starts a run of its own, which works
for two and a half seconds on what is due. In between nothing runs, so at night
or on a quiet day everything waits. The ledger is not added up either.

1. Does anything call `/api/cron/tick`? Look at the scheduler and its last run.
2. Does the call get in? 401 is a wrong `CRON_SECRET`: one that was changed in
   one place only looks like this. 503 is no secret on the deployment
   (`CRON_NOT_CONFIGURED`), or a database that does not answer
   (`SERVICE_UNAVAILABLE`).
3. Does the run end? A function that is killed at its limit starts and never
   ends. The log of the platform says so.

GitHub runs a schedule when it has room, which can be hours late, and turns it
off after 60 days without activity in the repository. Use another scheduler
([deploying](../deploy.md#the-tick-has-to-keep-its-times)).

## A flow has stopped

First look for steps that fail and are tried again. No alert tells of those
before their last try, an hour or two later. In `/ops/outbox`, a pending event
with many attempts is one, and its page has the last error. If there is none:

1. **Is it a holiday** for the bank or the exchange, or has the bank moved its
   file to another hour? Then take the alert and wait. After a move of more than
   three hours the app needs three to four weeks to know the new hour. Until then
   `/ops/alerts` says that it cannot tell, and nobody is told when that flow
   stops. Look at it once a day.
2. **Does the provider have a problem?** Look at its status page, or ask.
3. **Do requests still come in?** The alert links to the full list, the newest
   first. If there are no new ones, customers cannot send them: try it yourself,
   and look at what was released last.
4. **Do they stop somewhere?** All of them in one state points at the step after
   it. Look for its type in `/ops/outbox`.

A flow that ended for good, such as a product you no longer offer, is quiet for
ever. Take it out of `FLOWS` in `src/domain/alerts/checks.ts`: the type check
then names the other places. The alert ends with the release.

## The ledger does not add up

`/ops/ledger` lists what does not agree. The app cannot write such a thing, so
something went around it: a statement run by hand, a restored backup, a trigger
that is missing. Turn on the emergency stop first if money could leave because
of it, and call an engineer.

The entries are what happened. A balance that disagrees with them has to be set
back to their sum by hand. A journal cannot do that: it moves the balance and its
entries by the same amount.

The stop does not hold back customers, and a new withdrawal still locks money. So
do it in one transaction: lock the row of the balance first
(`SELECT ... FOR UPDATE`), then add up its entries, then write the sum.

If the entries themselves are wrong, that is a second step, and a journal that
undoes them comes after. The alert ends once a scheduled run has added the ledger
up again.

## The ledger does not answer

With the ledger in TigerBeetle. No money moves until it does.
[Its runbook](tigerbeetle.md#tigerbeetle-does-not-answer) says where to look.

## The two databases of the ledger differ, or were not compared

With the ledger in TigerBeetle. `/ops/ledger` lists each journal the two do not
agree on, with what happened and what to do, and says when they were last
compared. The rest is in [its runbook](tigerbeetle.md).

## The ledger has not been added up

The daily proof stops when one of its reads takes longer than five seconds. The
log has `alerts.ledger.not_proven` with the error. `/ops/ledger` adds it up with
more time, and says whether it is right.

That does not end the alert. A scheduled run has to do it too, in the time it
has. If the ledger has outgrown that, an engineer has to build a proof that
starts from a daily sum.

## Transfers, orders, conversions and decisions that wait

Each page says what holds its record and what to do. Behind them are
[stuck background work](stuck-background-work.md) and
[reconciliation](reconciliation.md).

## Messages do not get out

The alerts page says so in red, with a code. After 15 minutes the watcher outside
is no longer called, so it tells you too.

| Code                   | Usually                                              |
| ---------------------- | ---------------------------------------------------- |
| `HTTP_404`, `HTTP_403` | The webhook was removed or revoked. Make a new one   |
| `HTTP_429`             | Too many messages. It passes                         |
| `HTTP_5xx`, `TIMEOUT`  | The chat has a problem. It passes                    |
| `NAME_NOT_FOUND`       | The address is wrong                                 |
| `ADDRESS_REFUSED`      | The address leads into a private network             |
| `TLS`, `CONNECTION`    | Something between the app and the chat is in the way |

Set the new address in `ALERT_WEBHOOK_URL` and deploy. What waited goes out with
the first run after its wait, which is 15 minutes at most. Keep `/ops/alerts`
open: it starts runs.

## The watcher outside says that the calls stopped

One of five things, in the order to check them:

1. The app or its database is down. `/api/health` says which.
2. The schedule does not run ([above](#the-scheduled-job-does-not-run)).
3. Messages do not get out ([above](#messages-do-not-get-out)).
4. The watch fails. The log has `work.alerts.failed` with the error.
5. The call does not get there. The log has `alerts.heartbeat.failed`, and the
   alerts page says when the service was last called.
