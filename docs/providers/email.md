# Email

Mail to customers: the link to a new password, and the news about a recovery or new
backup codes ([recovery](../auth/recovery.md)). The interface is
`src/server/providers/email/port.ts`.

**Nobody gets a mail until you write an adapter.** The mock keeps them, and
`pnpm mail:last` prints the newest one. A production app on the mock warns at boot.

## What a failure does

- **Retryable:** tried again for an hour or more. Then the event is dead and
  [an alert](../runbooks/alerts.md) goes out.
- **Final:** a mail with a password link is dropped, since whoever asked can ask
  again. News about a recovery is never dropped, whatever you answer: the owner did
  not ask for it, and would not miss it.

Mail goes out behind the money's own work, so a mail vendor that is down holds no
payment back. If you add a mail, keep codes and links out of the subject: it shows on a
locked phone.

## A real adapter

All of it, with the names to change:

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
    // The status alone: the answer may quote the mail, and errors are logged
    const { status } = response
    throw new ProviderError({
      code: `EMAIL_HTTP_${status}`,
      // 401 and 403 are an expired key or an unconfirmed domain. You can fix
      // those, and then the mail goes out
      retryable: [401, 403, 429].includes(status) || status >= 500,
      provider: 'email',
    })
  },
})
```

[Wire it](README.md#adding-a-real-adapter), and before you switch it on:

- **Turn off click tracking.** It sends the password link through a third party.
- **Set up SPF, DKIM and DMARC** for the domain, or the mail lands in spam.
- **Watch bounces.** Vendors report them by webhook, and nothing here listens yet.
