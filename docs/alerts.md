# Alerts

The worst failures here raise no error. A job is switched off, a schedule stops, a
bank stops sending, and nothing fails: money just stops coming. Alerts are built to
notice that, and to tell someone who is not looking at the console.

The rules are in `src/domain/alerts`, the watch and the messages in
`src/server/alerts`. When one arrives, use [the runbook](runbooks/alerts.md). Why it is
built this way is in [ADR 0022](adr/0022-alerts-go-past-what-they-watch.md).

## What is watched

| Check             | It fires when                                                                                                                                                     | Look  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `work_stopped`    | The emergency stop or a pause has been on for 30 minutes                                                                                                          | Now   |
| `job_failing`     | A background job has thrown repeatedly for 30 minutes                                                                                                             | Now   |
| `work_behind`     | An event has been due, or stuck with its worker, for an hour                                                                                                      | Now   |
| `schedule_late`   | No scheduled run has ended for 45 minutes                                                                                                                         | Now   |
| `flow_quiet`      | Nothing came through a flow in a window that usually has 15 or more                                                                                               | Now   |
| `ledger_off`      | The ledger does not balance, TigerBeetle and Postgres differ, or TigerBeetle does not answer                                                                      | Now   |
| `ledger_unproven` | The ledger has not been added up, or its two databases compared, for two days                                                                                     | Today |
| `work_failed`     | An event used its last try                                                                                                                                        | Today |
| `money_waiting`   | A transfer has been parked for an hour, a transfer, order or conversion is stuck, or a hold, Travel Rule review, approval or bank difference has waited for a day | Today |
| `statements_late` | Bank statements are 36 hours behind, or one failed its checks                                                                                                     | Today |

The times are in `timings.ts`. The console's [Needs attention](ops.md#needs-attention)
list uses the same ones.

## Finding silence

Silence only means something next to what is usual. For each of five flows (bank
deposits, bank withdrawals, sends on chain, share orders, conversions) the app compares
the last 1, 3, 6, 12 and 24 hours with the same hours of the same weekday in the last
four weeks.

- **Usual is the second lowest of the four.** The lowest would let one bank holiday blind
  the check for a month. An average would take a shrinking flow for a dead one.
- **The shortest window with 15 or more decides.** The flow is quiet when nothing at all
  has come for somewhat longer than that window.
- **A batch counts as one event.** Forty payments in one file say nothing about the next
  file. A flow that comes in batches is judged only if they come at regular times.
- **An hour of slack** on either side forgives a late file or a clock change.
- **"Cannot tell" is an answer.** The console says so for a flow that is too small, too
  irregular or younger than three weeks. It never calls that one fine.

What that gets you, from a simulated year of each (`quiet.simulation.test.ts`):

| Traffic                                      | A stop is found after         | False alarms a year |
| -------------------------------------------- | ----------------------------- | ------------------- |
| 500 payments a day or more, one by one       | 1.5 to 2 hours                | None                |
| 100 a day, one by one                        | About 7 hours                 | None                |
| 20 a day, one by one                         | A bit more than a day         | None                |
| 500 a day, settled by a run every 15 minutes | 3 to 4 hours                  | None                |
| One file each working day, at the same hour  | 1 to 2 hours after it was due | One a bank holiday  |
| A file every hour                            | About 3 hours                 | None                |
| 20 batches a day, at no fixed time           | About 10 hours                | About 3             |
| 8 batches a day, at no fixed time            | About a day                   | About 8             |
| 3 batches a day, at no fixed time            | Mostly never, and it says so  | About 3             |

Know its blind spots. Office-hours traffic that stops near closing time is found the next
morning, or on Monday. A file that moves by more than three hours blinds its flow for
three to four weeks. Two bank holidays on the same weekday, such as Christmas and New
Year, blind that weekday until late January. And no flow is judged while the emergency
stop is on, or for as long again as the flow has to be quiet.

## From a problem to a message

1. Each run of background work looks first, at most every five minutes. The emergency
   stop does not hold it back.
2. A problem opens one alert, however many runs find it.
3. Urgent ones repeat after 30 minutes, then 1, 2, 4 and 8 hours after the start, then
   every 4 hours. Once someone takes it, far less often. The others repeat daily.
4. If failures double, and by ten at least, it is said again at once. A new wave should
   not hide behind a known one.
5. It ends when two looks ten minutes apart find the problem gone. Nobody can close one
   by hand.

A message has no customer, amount or count in it. Staff can be customers too, and
everyone reads the same chat ([more](security.md#information-disclosure)).

## Who tells you when what breaks

An app that is down cannot say so. At the end of each scheduled run it calls
`HEARTBEAT_URL`, and a service there tells you when the calls stop. The app skips the
call on purpose when its watch fails or a message has been undelivered for 15 minutes.

| What breaks                                  | Who tells you                              |
| -------------------------------------------- | ------------------------------------------ |
| A flow, an event, a job, a queue, the ledger | The app                                    |
| The schedule, while people use the app       | The app, from the runs their requests kick |
| The schedule, on a quiet night               | The heartbeat service                      |
| The app or its database                      | The heartbeat service                      |
| The chat, or the watch itself                | The heartbeat service                      |
| The heartbeat service                        | Nobody. The console shows its last call    |

## Setting it up

| Setting                       | What it is                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| `ALERTS_PROVIDER`             | `webhook`. The default, `mock`, tells nobody                                                    |
| `ALERT_WEBHOOK_URL`           | A chat webhook that takes `{"text": "..."}`, such as Slack, Mattermost or Google Chat. A secret |
| `HEARTBEAT_URL`               | An address that expects a regular `POST`, such as a Healthchecks check. A secret                |
| `SCHEDULE_LATE_AFTER_MINUTES` | 45 by default. Set it to three times your interval                                              |

Then cause one. Turn on the emergency stop in staging, leave it on for half an hour, and
see the message arrive. Until then it is a guess.

Do not rely on the schedule in this repository. GitHub ran it 54 times in 18 days where
about 1,700 runs were due. [Use a scheduler that keeps its
times](deploy.md#the-tick-has-to-keep-its-times).

## What it leaves out

- **Errors.** A wave of 500s is only log lines (`api.error`). A broken sign-in shows up
  once payments go quiet, hours later. Add an error tracker.
- **On-call.** One channel, no rota, no escalation. Put a pager behind the same port.
- **Flows that slow down** but still move, and one bank of several.
- **Bank holidays.** Take the alert and wait.
- **Identity and business reviews, and failing webhooks.** No money waits in them. The
  console shows both.
- **Large ledgers.** Adding up reads every entry, once a day, and gives up on a read after
  five seconds. A ledger that outgrows this gets `ledger_unproven` and needs a check that
  starts from a daily sum.
