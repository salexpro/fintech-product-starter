# Screening

Screening checks a movement of money against sanctions lists and risk
rules before the money moves. It is one of the provider kinds in
[the providers guide](README.md): a port the app owns, a mock that is
the default, and room for a real adapter behind the same port.

- The port: `src/server/providers/screening/port.ts`
- The mock: `src/server/providers/screening/mock.ts`
- The handle: `screeningProvider` in `src/server/providers/screening`
- The setting: `SCREENING_PROVIDER`, `mock` by default

What happens with the answer is the business of the holds module. See
[the screening holds flow](../flows/screening-holds.md).

## The port

```ts
interface ScreeningPort {
  screen(request: ScreeningProviderRequest): Promise<ScreeningVerdict>
}
```

The request carries the subject (a transfer and its id), the customer,
the direction, the asset, the amount in minor units and the other side
of the movement with its whole reference. It also carries a `key`, and
the name of the person who receives a send when it is not the customer.
The mock does not read that name. The app does not store it, and takes it
out of what the provider says back before it keeps that.

The answer is one of two:

| Outcome  | Carries                                    | The app then              |
| -------- | ------------------------------------------ | ------------------------- |
| `clear`  | The provider's reference for its check     | Lets the movement go on   |
| `review` | A reason, the reference and some `details` | Opens a hold for a person |

A provider can give two reasons for a review:
`SCREENING_COUNTERPARTY_WATCHED` when it knows the other side from a
list, and `SCREENING_PROVIDER_REVIEW` for anything else. A real adapter
maps its vendor's categories onto these two. `details` is plain JSON
for the reviewer. It is stored on the hold, shown in the ops console
and never sent to the customer.

The check does not trust the reason to be one of the two. A reason in
any other words, free text or a code this app does not list, would fail
the reason-code check of the hold and roll the flow back on every try.
It is held as `SCREENING_PROVIDER_REVIEW`, and the provider's words are
kept in the hold's details as `providerReason`, for ops only.

## Where it is called

In one place: the check behind `screen`, in
`src/server/compliance/check.ts`. A flow calls `screen` from the outbox
handler that runs after a withdrawal was created, so the provider is
never called from a route (see [the providers guide](README.md)).

- **Every movement is sent.** A house rule, such as the review limit,
  adds a reason to hold and never replaces screening. When both flag a
  movement, the hold carries the provider's reason, and the rule's
  facts sit next to the provider's finding in its details.
- **One call per subject.** The key is
  `providerKey('screening', type, id)`, which is `screening:<type>:<id>`.
  It names the step and the subject, never the outbox event, so it is
  the same on every attempt: a handler that runs again after a crash, a
  requeued event, or a try after a timeout. Each gets the first answer,
  and no second case is started on the provider's side.
- **A subject that was held is not sent again.** Once a hold exists
  for a subject, a person's decision is the answer. The hold was opened
  after the provider was asked, so a release never lets an unscreened
  movement through.

## The mock

The mock clears every movement, except these. All of them are made up:
the account numbers belong to no bank and the addresses to no chain.

| What the movement has                                    | Example                       | Answer   | Reason on the hold               |
| -------------------------------------------------------- | ----------------------------- | -------- | -------------------------------- |
| An amount whose minor units end in `66`                  | 250.66 USD, 25.000066 ACUSD   | `review` | `SCREENING_PROVIDER_REVIEW`      |
| A six-decimal amount whose minor units end in `660000`   | 25.66 ACUSD                   | `review` | `SCREENING_PROVIDER_REVIEW`      |
| The bank account `9900000001`                            | A withdrawal to that account  | `review` | `SCREENING_COUNTERPARTY_WATCHED` |
| The bank account `9900000002`                            | A withdrawal to that account  | `review` | `SCREENING_COUNTERPARTY_WATCHED` |
| The address `0xbad0000000000000000000000000000000000001` | A withdrawal to that address  | `review` | `SCREENING_COUNTERPARTY_WATCHED` |
| The address `0xbad0000000000000000000000000000000000002` | A withdrawal to that address  | `review` | `SCREENING_COUNTERPARTY_WATCHED` |
| Anything else                                            | 120.50 USD to another account | `clear`  | No hold                          |

- The digits are of the amount in minor units. For dollars, `66` is an
  amount that ends in 66 cents. The stablecoin has six decimals, and
  nobody types the last two, so an amount that ends in .66 asks for a
  review as well.
- A counterparty matches by its kind and its whole reference, without
  regard to case or to spaces around it. The flow has to hand
  screening the account number or the address itself for a match.
- When both apply, the watched counterparty is the reason.
- The answer is deterministic: the same movement always gets the same
  one.
- Each check is kept in `mock_provider_records` under the kind
  `screening`, with a reference that starts with `mock_scr_`. A
  repeated call under the same key returns that first check.

To see a hold on a laptop, withdraw an amount that ends in .66, or more
than the review limit. The limit is a rule of the app and not of the
provider. It is in `src/domain/compliance/rules.ts`.

## Errors

An adapter throws `ProviderError`, as every kind does. What the check
does with it:

| The failure                                       | What happens                                          |
| ------------------------------------------------- | ----------------------------------------------------- |
| Retryable: an outage, a timeout, anything unknown | It is thrown on. The outbox retries the event later   |
| Not retryable: a request it will never accept     | A hold opens with the reason `SCREENING_CHECK_FAILED` |

Either way the movement is not cleared. A withdrawal is never passed
unscreened because the provider was down.

**The check waits at most five seconds**, `SCREENING_PROVIDER_DEADLINE_MS`
in the port. The call is made in the flow's transaction, with the
subject locked, so a provider that hangs must not hold them open. At
the deadline the request's `signal` is aborted, the wait ends even if
the adapter ignores it, and the call counts as a retryable
`PROVIDER_TIMEOUT`. The provider may have taken the call all the same:
the retry sends the same key and gets that first answer.

## Adding a real adapter

The steps are in [the providers guide](README.md). For this kind:

1. Send `request.key` as the vendor's idempotency key.
2. Map the vendor's result to `clear` or `review`, and its categories
   to the two reasons above.
3. Put what a reviewer needs into `details`: the list, the matched
   entry, a score. No credentials, and nothing a customer should see.
4. Map an outage or a timeout to a retryable `ProviderError`, and a
   request the vendor refuses for good to one that is not retryable.
5. Hand `request.signal` to the vendor request, so it stops when the
   app stops waiting.
