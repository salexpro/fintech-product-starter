# Alerts

The ops console shows what waits to whoever opens it. An alert goes out
to somebody who has not: a message to a chat when money stops moving,
again while it goes on, and once more when it is over.

- The rules: `src/domain/alerts`
- The watch, the messages and the call outside: `src/server/alerts`
- The channel: [the alerts port](providers/alerts.md)
- When one comes: [the runbook](runbooks/alerts.md)
- Why it is built this way:
  [ADR 0022](adr/0022-alerts-go-past-what-they-watch.md)

## What is watched

| Check             | Somebody is told when                                                                                                                                                                                    | How soon to look |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `work_stopped`    | The emergency stop, or the pause of a type of event, has been on for 30 minutes                                                                                                                          | Now              |
| `job_failing`     | A job of background work has thrown again and again for 30 minutes                                                                                                                                       | Now              |
| `work_behind`     | A step of background work has been due for an hour, and the runs since did not get to it, or its worker has had it for an hour                                                                           | Now              |
| `schedule_late`   | No scheduled run has ended for 45 minutes (`SCHEDULE_LATE_AFTER_MINUTES`)                                                                                                                                | Now              |
| `flow_quiet`      | Nothing comes through a flow in a time in which 15 or more usually come                                                                                                                                  | Now              |
| `ledger_off`      | The ledger does not add up, TigerBeetle and Postgres differ, or TigerBeetle does not answer. Each is told by itself                                                                                      | Now              |
| `ledger_unproven` | Nobody has added the ledger up for two days, or compared its two databases                                                                                                                               | Today            |
| `work_failed`     | A step of background work has used its last try                                                                                                                                                          | Today            |
| `money_waiting`   | A transfer has been parked for an hour, a transfer, an order or a conversion is stuck, or a hold, a Travel Rule review, a request for a second person or a difference with the bank has waited for a day | Today            |
| `statements_late` | The bank's statements are 36 hours behind, or one did not pass its checks                                                                                                                                | Today            |

What waits is counted the way the home of the console counts it, so an
alert and the screen it sends somebody to go by the same rules. The home
calls a queue urgent by the same times ([docs/ops.md](ops.md#needs-attention)).
The times are in `src/domain/alerts/timings.ts` and `quiet.ts`, and that of the bank's
statements is in `src/domain/reconciliation/statement.ts`.

## Silence

A job that is switched off by mistake fails nothing and leaves nothing
stuck. No error is logged and no queue grows. Money only stops coming. The
one trace is silence, and silence shows only next to what is usual.

Five flows are watched for it, each by itself: deposits from banks,
withdrawals to banks, sends on chain, share orders and conversions. For
each, the app knows when the last one came through, and how many came in
the same 1, 3, 6, 12 and 24 hours of the same weekday, in each of the four
weeks before.

- **Usual** is the second lowest of the four weeks. One bank holiday then
  does not blind the check for a month, and a flow that shrinks is not taken
  for one that stopped.
- **The shortest window in which 15 or more are usual decides.** Quiet is
  nothing at all for a while longer than that window.
- **Each window is counted three times**, an hour earlier, at the same time
  and an hour later, and the fewest count. So a bank that sends its file up
  to an hour late, or a market abroad whose clocks have changed, does not look
  like one that stopped.
- **A batch counts once.** Forty payments in one file are one event, and say
  little about the next file. So the app also counts in how many steps of ten
  minutes they came. Five in an hour tell something, or ten in a longer window.
  With fewer the flow comes in batches. Then a window decides only when a batch
  came each time one was due, with one missed at the most, and it waits longer.
  One is due on a weekday on which one came in two of the four weeks. A window
  that cannot decide leaves it to the next longer one.
- **It is judged as of the look before.** A run looks first and asks the bank
  after. So when the app itself was away, no flow seems to have stopped before
  the app has asked again. A busy one that has not moved in the minutes after
  that is told, and is soon over.
- **Once a flow is found quiet it stays so** until something comes through,
  also at night, when nothing would be usual.
- **Cannot tell** is what the console says of a flow that is too small, that
  comes in a few batches at no fixed time, or that is younger than three weeks.
  It is never called fine.

| What comes, day and night unless it says so  | A stop is found after             | False alarms a year |
| -------------------------------------------- | --------------------------------- | ------------------- |
| 500 payments a day or more, one by one       | An hour and a half to two         | None                |
| 100 a day, one by one                        | About seven hours                 | None                |
| 20 a day, one by one                         | A bit more than a day             | None                |
| 500 a day, settled by a run every 15 minutes | Three to four hours               | None                |
| One file each working day, at the same hour  | An hour or two after it was due   | One a bank holiday  |
| A file every hour                            | About three hours                 | None                |
| 20 batches a day, at no fixed time           | About ten hours                   | About 3             |
| 8 batches a day, at no fixed time            | About a day                       | About 8             |
| 3 batches a day, at no fixed time            | Mostly not at all, and it says so | About 3             |

`src/domain/alerts/quiet.simulation.test.ts` plays a year of each. The numbers for
batches are the average of ten such years. Another test holds the simulation to
what the database counts.

When a bank moves its file to another hour, the app takes that for a stop two to
four times. After a move of more than three hours it then cannot tell for three to
four weeks, until the new hour is known, and the console says so.

Payments that come in office hours and stop near their end are found the next
morning, and after a Friday on Monday. No flow is judged while the emergency
stop is on, nor until it has been off for as long as the flow has to be quiet:
a stop that is used every day leaves a small flow unwatched.

On a day on which banks are closed the bank flows are quiet, and the app
says so. Somebody takes it, and that is all. Two such days on one weekday, as
Christmas and New Year are, do blind the check for that weekday until late in
January.

## From a problem to a message

1. **The app looks**, first thing in a run of background work, and not more
   often than every five minutes. The emergency stop does not hold it back.
2. **A problem opens one alert**, however many runs find it. A message is
   written with it, in the same transaction, and sent right after. The urgent
   ones go first.
3. **It is said again** after half an hour, one hour, two, four and eight, and
   from then on every four hours. Once somebody has taken it, that is after
   four hours, eight, sixteen and thirty-two, and then once a day. What only
   has to be looked at today is said once a day from the start.
4. **It is said at once when there is much more of it**: twice as many as when
   it was last said, and ten more at least. Five hundred new failures do not
   hide behind the one that is known since yesterday, nor behind five hundred
   that were dealt with this morning. This goes for steps that gave up, and for
   transfers, orders and conversions that are stuck. Decisions that wait for a
   person are said once a day, however many there are.
5. **It ends when the app has found the problem gone, and finds it gone again
   ten minutes later.** A last message says so. Nobody can close an alert.
   Taking one shows the others on the page who is on it, and is written to the
   audit log.

An alert that is out stays until its cause is gone, and not only until it is
young again. A stop that somebody turned off and on again has a new time, and
is still the same stop. Only decisions are different: some always wait there, so
that alert ends when none has waited for a day.

A message says what is wrong, what to do, and has a link to the console. It has
no customer, no record and no amount in it, and does not say how many records
wait or for how long. Everybody reads the same one, also a member of staff whose own
withdrawal is held ([security](security.md#information-disclosure)).

## Who tells you when what breaks

A message cannot say that messages do not get out, and an app that is down
says nothing. So there are two ways out, and each covers the other. At the end
of every scheduled run the app calls an address outside (`HEARTBEAT_URL`). A
service there expects the calls, and tells somebody when they stop. The app
leaves the call out on purpose when its watch failed or when a message has not
got out for 15 minutes.

| What breaks                                      | Who tells you                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| A flow, a step, a job, a queue, the ledger       | The app                                                                        |
| The schedule, while people use the app           | The app, from the runs that follow their requests                              |
| The schedule, while nobody uses the app          | The service outside                                                            |
| The app, or its database                         | The service outside                                                            |
| The channel, such as an address that was revoked | The service outside, once a message has waited for 15 minutes, and the console |
| The watch, by a fault of its own                 | The service outside                                                            |
| The service outside                              | Nobody. The console says when it was last called                               |

## Setting it up

| Setting                       | What it is                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `ALERTS_PROVIDER`             | `webhook`, or `mock`, the default, which tells nobody. A product that starts on `mock` says so in its log               |
| `ALERT_WEBHOOK_URL`           | The incoming webhook of a chat that takes `{"text": "..."}`, as Slack, Mattermost and Google Chat do. A secret          |
| `HEARTBEAT_URL`               | An address that a service expects to be called, by `POST` with an empty body, such as a check of Healthchecks. A secret |
| `SCHEDULE_LATE_AFTER_MINUTES` | 45 by default. Three times what the schedule promises is a good value                                                   |

Then make one alert on purpose: turn on the emergency stop in the outbox of a
staging deployment, and leave it on. The message comes with the first run after
half an hour. An alert nobody has ever seen arrive is a guess.

**The schedule of this repository is not one to rely on.**
`.github/workflows/tick.yml` asks for a run every 15 minutes, and GitHub may
run it far less often. On the public demo it ran 54 times in 18 days of
December 2026, where about 1,700 were due, with 20 hours between two of them.
With the default setting an alert says so. Call `/api/cron/tick` from a
scheduler that keeps its times
([deploying](deploy.md#the-tick-has-to-keep-its-times)).

## What it costs

A look is about 35 short statements, and comes every five minutes at the most
often. Any other run adds three. Each flow reads the rows of about a day in each of
four weeks, from an index on their time. With a million transfers the five take
a fifth of a second.

Sending takes no time from the money's own work. A run that has messages to
send gets a quarter of its budget on top, and may be in the middle of one then:
about ten seconds at most on a scheduled run. What is left goes with the next.

Adding the ledger up reads every entry there is. So it is done once a day, at
the end of a scheduled run, and each of its reads stops after five seconds. A
ledger that has grown past that gets `ledger_unproven`. It then needs a proof
that starts from a daily sum, which is not built here.

## What it leaves out

- **Who is on call.** There is one channel. Lists, turns and calling a second
  person are what a pager is for: it goes behind the same port.
- **A flow that has slowed down** and still moves, and a part of a flow, such
  as one bank of two. A part becomes a flow of its own with a few lines in
  `src/server/alerts/flows.ts` and `src/domain/alerts`.
- **A calendar of bank holidays.**
- **A job that never gets its turn.** When slow steps use up every run, the jobs
  after them do not run. The answer of the run says so (`outOfTime`), and
  `work_behind` tells of it once an event has waited for an hour as well.
- **Metrics and tracing.** An alert says that money stopped. Why a request is
  slow is another question, and has no answer here yet.
- **Identity and business reviews.** No money waits in them.
- **Webhooks to other systems.** One that fails shows in the console, under
  Integrations.
