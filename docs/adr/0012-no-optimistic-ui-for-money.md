# 0012: No optimistic UI for money

Status: accepted

Date: 2026-11-30

## Context

An interface feels fast when it shows the result of an action before
the server has confirmed it. A like turns red at once, a message shows
as sent. If the server later says no, the interface quietly takes it
back. For most data that is a fair trade: a wrong guess lasts a second
and costs nothing.

Money is different in three ways.

- **The answer is often not "yes" or "no" but "not yet".** A deposit is
  accepted by the bank in a second and arrives hours or days later. A
  withdrawal can be held for review. "Done" on screen would be wrong for
  most of a transfer's life, not for a second.
- **A wrong guess changes what people do.** A customer who is shown a
  deposit as arrived spends it, or tells someone it is paid. A customer
  who is shown a withdrawal as sent closes the account it came from.
  Taking the guess back afterwards does not take back what they did.
- **A request can succeed and fail later.** A transfer the bank took can
  come back. An answer that was true when it was sent stops being true.

The query library this app uses makes optimistic updates easy, and so
do most others. Without a rule, each screen decides for itself.

## Decision

No screen shows a movement of money as having happened before the
server says the ledger has it.

- **A write shows only what the server answered.** A form is busy while
  its request is in flight, and nothing on the page changes until the
  answer comes. A mutation that moves money has no `onMutate` and
  writes nothing into the query cache. `writePolicy` sends it once and
  never retries it by itself.
- **The answer is a waiting state.** Creating a transfer answers 201
  with a transfer that is `processing`. The screen shows that, and the
  amount is shown as pending or locked only because the ledger already
  holds it so: a withdrawal's lock is posted in the request, a deposit's
  pending amount once the bank has taken it.
- **The state comes from the ledger, through the server.** The status
  page polls `GET /api/v1/transfers/{id}` until the transfer is final.
  Then it stops and reads the balances again. Balances are never worked
  out in the browser, and never written into the cache by a flow.
- **A short list of states for people.** The product keeps more states
  than a customer should read. The API maps them to `processing`,
  `in_review`, `completed`, `returned` and `failed`. A step under way,
  a retry and a transfer parked for a person are all `processing`.
  `completed` is shown only when the transfer settled in the ledger.
- **A replay does not bring back an old success.** A request replayed
  under its idempotency key after the transfer failed answers 409, not
  the stored 201 ([ADR 0005](0005-four-layer-idempotency.md)).
- **A failure says what happened to the money first.** "Nothing was
  added to your balance" or "The money is in your available balance
  again", then what the customer can do.

## Alternatives

- **Optimistic with rollback.** Show "sent" at once and take it back on
  an error. Fast, and wrong for every transfer that is still on its
  way, which is most of them.
- **Optimistic for the request, honest for the outcome.** Show "request
  received" before the server answers. A small gain, since the request
  answers in well under a second, and it blurs the one moment the
  customer most needs to be sure of: whether their request reached us.
- **Push instead of polling.** The server tells the page when a
  transfer moves. Faster, and the same rule. It needs a channel the app
  does not have yet, and polling stays as the fallback.

## Consequences

- A transfer looks slower than an optimistic interface would make it
  look. That is the true speed, and the screens say so in words: "This
  page updates by itself", "You can spend it once it has arrived".
- Every flow needs a waiting state that is worth looking at: the amount,
  what it means, and a timeline of the steps so far.
- A status page polls. Each poll also starts a short run of background
  work on the server, so a customer who is watching keeps the transfer
  moving ([ADR 0007](0007-background-work-on-serverless.md)). That
  costs requests. Stopping once the transfer is final is not enough on
  its own, because a transfer in review can wait for days. So the page
  asks every 2 seconds for the first minute after the last change, then
  every 30 seconds, then every 60, and again when the person comes back
  to the tab (`pollInterval` in `src/lib/api/polling.ts`). A list polls
  its first page only, and a 4xx answer stops the polling.
- A completed bank transfer can still come back later. The page has
  stopped polling by then, and the list and the balances show the change
  the next time they are read. The API documents it on `final`.
- Code review has one more rule to check: no optimistic update and no
  cache write in a flow that moves money.
