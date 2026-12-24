# Alerts

Where a message goes when money stops moving
([how alerts work](../alerts.md)).

- The port: `src/server/providers/alerts/port.ts`
- The adapters: `webhook.ts` and `mock.ts` next to it
- The setting: `ALERTS_PROVIDER`, `mock` by default

## The port

`send({ id, alertId, kind, severity, text })` resolves once the other side has
taken the message, and throws a `ProviderError` when it has not. The message is
then tried again, after 30 seconds at first and every 15 minutes at the
slowest, for as long as it takes.

| Field      | For                                                                           |
| ---------- | ----------------------------------------------------------------------------- |
| `id`       | The same for every try. A message can come a second time                      |
| `alertId`  | The same for every message about one problem. A pager groups by it            |
| `kind`     | `opened`, `reminder` or `closed`                                              |
| `severity` | `now` or `today`                                                              |
| `text`     | Everything that has to be said, in plain text, with the link on its last line |

It is called outside the outbox, by the watch itself, in a transaction that
holds the message. The code of the error is kept and shown to staff, and its
message goes to the log. Neither may hold the address, which is a secret.

## `webhook`

Sends `{"text": "..."}` by `POST` to `ALERT_WEBHOOK_URL`. The incoming webhooks
of Slack, Mattermost and Google Chat take that. It sends no other field, since
some refuse one they do not know.

The call goes out the way the app's other webhooks do
(`src/server/integrations/send.ts`): https only, to a public address, with no
redirect followed and a deadline of five seconds. A chat inside a private
network needs an adapter of its own.

A failed try is kept as `HTTP_404`, `TIMEOUT`, `TLS` and the like. A 404 or a
403 usually means that the address was revoked. A chat that takes a message and
answers after more than five seconds gets it again with each try.

## `mock`

Takes every message, keeps it with the other mocks' records and tells nobody.
The console shows the texts, and says that they went nowhere. The demo runs on
it.

## Another adapter

A pager takes `opened` as its trigger and `closed` as its resolve, with
`alertId` as the key that joins them. A `reminder` becomes a note on the same
incident, since a pager has reminders of its own. Map `now` to what wakes somebody
and `today` to what does not.
