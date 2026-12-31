# Alerts

Where a message goes when money stops moving. What is watched, and how to set it up:
[alerts](../alerts.md). The interface is `src/server/providers/alerts/port.ts`.

`webhook` posts `{"text": "..."}` to `ALERT_WEBHOOK_URL`, which Slack, Mattermost and
Google Chat take. It goes only to public https addresses. A chat inside a private
network needs an adapter of its own. A failed try is kept as `HTTP_404`, `TIMEOUT` and
the like, and repeated until it gets through. 403 or 404 usually means that the
address was revoked. A chat that takes longer than five seconds to answer gets the
message again.

`mock` keeps the messages for the console and tells nobody.

## A pager

`opened` triggers, `closed` resolves, and `alertId` joins them. Make a `reminder` a
note, since pagers have reminders of their own. Map the severity `now` to what wakes
somebody and `today` to what does not. The address is a secret: keep it out of errors.
