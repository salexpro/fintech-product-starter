# Email

Mail to a person who has an account here. Today that is the way back into an
account and the news about it ([recovery](../auth/recovery.md)).

- The port: `src/server/providers/email/port.ts`
- The adapter: `mock.ts` next to it
- The setting: `EMAIL_PROVIDER`, `mock` by default

## The port

`send({ id, to, subject, text })` resolves once the provider has taken the
mail, and throws a `ProviderError` when it has not.

| Field     | For                                                                       |
| --------- | ------------------------------------------------------------------------- |
| `id`      | The same for every try of one mail. Hand it on as the idempotency key     |
| `to`      | One address                                                               |
| `subject` | Never a code or a link: it shows on a locked phone                        |
| `text`    | Plain text. A link stands on a line of its own, and is good for something |

- `retryable: true` is for an outage or a timeout, and for what somebody on your
  side can put right, such as a key that ran out. The mail is tried again for an
  hour or more, and then its event is dead: the console shows it, and
  [the alert](../runbooks/alerts.md) goes out.
- `retryable: false` is for a mail that will never go, such as one to an
  address the provider refuses. The mail with a link to a new password is
  dropped then, with a line in the log: whoever asked can ask again.
- **The news about a recovery or new backup codes is never dropped.** The owner
  did not ask for it and would not miss it. It is tried again whatever
  `retryable` says, until its event is dead.
- **No error may hold the text of the mail.** Errors are logged and shown to
  staff, and the text can have a link to a new password in it.

Every mail goes out from the outbox, so it is neither lost with a process that
dies nor sent for something that was rolled back. It goes in the lane of the
deliveries, after the money's own work: a provider that is down holds no
payment back. A provider that took a mail and did not say so gets it again
under the same `id`. The mail with a link to a new password is the exception.
Each try of it has a link and an `id` of its own, so a person may get two, and
both work ([why](../auth/recovery.md#the-link)).

## `mock`

Takes every mail and keeps it with the other mocks' records, links included.
Nobody gets it. In development `pnpm mail:last` prints the newest one, and
`pnpm mail:last jordan@example.com` the newest to an address.

A production app with a database that still runs on the mock says so when it
starts: nobody who forgot their password would get back in.

## An adapter of your own

Most providers take a mail as JSON over HTTPS. This is all of one, with names
to change:

```ts
import { ProviderError } from '../errors'
import type { EmailPort } from './port'

export const createHttpEmail = (url: string, key: string): EmailPort => ({
  async send({ id, to, subject, text }) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'idempotency-key': id,
      },
      body: JSON.stringify({ from: 'security@example.com', to, subject, text }),
      signal: AbortSignal.timeout(4_000),
    })
    if (response.ok) return
    // The status alone. What the provider answered may quote the mail
    const { status } = response
    throw new ProviderError({
      code: `EMAIL_HTTP_${status}`,
      // 401 and 403: a key that ran out, or a domain nobody has confirmed.
      // Somebody can put that right, and then the mail goes out
      retryable: [401, 403, 429].includes(status) || status >= 500,
      provider: 'email',
    })
  },
})
```

Then name it in `PROVIDER_ADAPTERS` (`src/server/providers/kinds.ts`), add its
factory in `src/server/providers/email/index.ts`, and put the address and the
key in `src/server/env.ts`. TypeScript refuses one without the other.

Before you switch it on:

- **Turn off click tracking.** It rewrites the link to a new password, so that
  a third party sees it first.
- **Send from a domain with SPF, DKIM and DMARC.** Without them the mail lands
  in spam, or somebody else sends mail like it.
- **Watch what does not arrive.** The port says that a mail was taken, not that
  it was read. Most providers report bounces with a webhook, and nothing here
  listens for one yet.
