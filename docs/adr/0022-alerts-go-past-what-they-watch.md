# 0022: Alerts go past what they watch

Status: accepted

Date: 2026-12-24

## Context

The console counts what waits, and only for somebody who opens it. The worst
faults of a product that moves money are the ones in which nothing fails: a
job is turned off for a release and not turned on again, and for weeks no
error, no retry and no queue says so.

It happened here while this was written. The demo's schedule asks for a run
every 15 minutes. In 18 days of December 2026 it ran 54 times, where about
1,700 were due, and nobody knew.

An alert that is built like the rest of the app shares its faults. Sent
through the outbox, the alert about a stopped outbox waits in the outbox.
Sent by a job, the alert about a dead schedule never runs.

## Decision

- **The watch runs first in every run of background work, and the emergency
  stop does not hold it back.** It sends its own messages, claimed row by
  row, and never through the outbox.
- **Silence is a finding.** Each flow is compared with the same hours of the
  last four weeks. No other check sees a job that is switched off. What comes
  in one batch counts once: counted payment by payment, a flow of eight batches
  a day would ring every day.
- **Two ways out, and each covers the other.** At the end of a scheduled run
  the app calls an address outside. It leaves the call out when its watch
  failed or a message cannot get out, so the silence tells what the app cannot.
- **An alert ends when its problem does.** Nobody can close one. A person can
  take it. That is written to the audit log, and an urgent alert is then said
  again less often.
- **One problem is one alert.** The run that looks holds one row, and a unique
  index backs it. A problem that comes and goes within ten minutes stays one.
- **No name, no record and no amount in a message, and not how many records
  wait or for how long.** So any chat will do.
- **One adapter that is real.** Every other kind of provider has only its mock
  here. A chat that takes `{"text": "..."}` needs no account and no SDK, and
  alerts nobody can receive would prove nothing.

## Consequences

- A slow channel delays a run by a quarter of its budget and one message, which
  can take five seconds. The money's work then has its whole budget all the
  same. A run stops at the first message that does not get out, and the
  waits between tries grow to 15 minutes.
- A message can come twice: when the channel's answer comes too late, or when
  the app dies before it has noted it. It cannot get lost.
- A run that is frozen while it looks holds the others back for 15 seconds at
  most. Then the database ends its transaction.
- The outside service has to be set up by hand, and nothing watches it.
- Alerts are about the whole platform. A member of staff who is also a customer
  can learn from one that something waits which their own lists leave out
  ([security](../security.md#information-disclosure)).
- A new flow or queue has to be added to the watch by whoever builds it. A new
  job or a new type of event is watched from its first run.
