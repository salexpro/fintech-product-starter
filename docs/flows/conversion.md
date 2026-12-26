# Conversion: dollars and ACUSD

A customer turns dollars into ACUSD, the stablecoin, or ACUSD back into
dollars, one to one and in whole cents. A conversion sets aside what it
takes and is sent to the issuer in the background. A mint shows the new
ACUSD as pending until the chain confirms it. A burn keeps the ACUSD
locked until the chain confirms it, and the dollars arrive then.
Nothing is shown as done before it is.

- Rules: `src/domain/conversions`
- Server: `src/server/conversions`
- Table: `conversions` in `src/server/db/schema/conversions.ts`
- Routes: `src/app/api/v1/conversions`
- Screen: `/app/convert`, from `src/components/convert`
- Provider: [the issuer](../providers/issuer.md)

`mint` turns dollars into ACUSD and `burn` turns ACUSD into dollars.
The amount is always the dollar amount in cents. ACUSD has six
decimals, so the same value in ACUSD is exact and no step rounds.

## States

| State       | Meaning                                                      | Shown as      |
| ----------- | ------------------------------------------------------------ | ------------- |
| `locked`    | Accepted here. What it takes is locked                       | `in_progress` |
| `submitted` | The issuer accepted it. Reserved and submitted are posted    | `in_progress` |
| `confirmed` | The chain confirmed it. The customer can use what they asked | `confirmed`   |
| `failed`    | It did not go through. Every step it posted is undone        | `failed`      |

```
locked    -> submitted, failed
submitted -> confirmed, failed
```

## The ledger: four steps, three states

The conversion templates have four steps for each direction: lock,
reserve, submit and confirm ([the ledger](../ledger.md)). The record
has no state of its own for reserve, because **reserve and submit are
always posted together, in one transaction**, at the moment the issuer
accepts the request:

| When                             | Posted                                           | State       |
| -------------------------------- | ------------------------------------------------ | ----------- |
| The request                      | lock                                             | `locked`    |
| The issuer accepts it            | reserve and submit, at once                      | `submitted` |
| The chain confirms it            | confirm                                          | `confirmed` |
| The issuer refuses it            | lock reverted                                    | `failed`    |
| The chain fails after acceptance | submit, reserve and lock reverted, in that order | `failed`    |

Why. After a mint's reserve and before its submit, the customer's
dollars are no longer locked and no ACUSD is due to them yet, so the
money would show nowhere in their balances. Posting the two together
closes that gap. Until the issuer accepts, the dollars stay locked,
where the customer sees them. A burn has no such gap, and follows the
same rule so the two directions read the same.

A mint takes the two journals from `mintAccepted` in
`src/domain/ledger/templates/conversion.ts`, and a failure on chain
undoes them with `mintAccepted.revert`, so no code posts one without
the other. `reservedAndSubmitted` in `src/server/conversions/progress.ts`
is where the flow picks them.

What the customer sees at each commit, in cents of dollars and ACUSD
taken one to one, is never less than they are owed:

| After               | Mint                             | Burn                  |
| ------------------- | -------------------------------- | --------------------- |
| The request         | Dollars locked                   | ACUSD locked          |
| The issuer accepts  | ACUSD pending (the `due` bucket) | ACUSD still locked    |
| The chain confirms  | ACUSD available                  | Dollars available     |
| A failure, any time | Dollars available again          | ACUSD available again |

The integration tests check this sum after every commit of both
directions, for every failure path, and that when nothing is in flight
the dollars in `plat:reserve` equal the ACUSD in `plat:circulation`.

## The flow

```
POST /api/v1/conversions
  requireCapability(convert)
  insert the conversion              locked
  transition, audit row
  outbox: conversion.created
  post the lock                      conversion.<direction>.locked
  kickBackgroundWork()
  201 with the conversion, locked

conversion.created handler           (outbox, under the conversion's lock)
  issuer.mint or issuer.burn, key = mint:<id> or burn:<id>
  accepted: post reserve and submit, submitted, next_attempt_at set
  refused for good: revert the lock, failed
  retryable failure: throw, the money stays locked, the outbox retries

conversions.poll sweeper
  due submitted conversions, FOR UPDATE SKIP LOCKED
  attempt + 1, next_attempt_at pushed forward
  outbox: conversion.poll, key attempt:<n>

conversion.poll handler
  issuer.status
  pending: nothing
  confirmed: post confirm, confirmed
  failed: revert submit, reserve and lock, failed
```

A reason from the issuer is stored only as one of the conversion's own
codes (`conversionReasonFromProvider`): free text such as `R-17 price
limit` would fail the CHECK on the reason columns and freeze the
conversion. Anything else is stored as `ISSUER_REJECTED` at submit or
`CHAIN_FAILED` after it, with the issuer's words in the transition's
detail as `providerReason`.

A conversion of an account that is frozen, or was since the customer asked,
does not go to the issuer. It fails with `ACCOUNT_PAUSED` and the lock is
undone. When an earlier try got no answer, the issuer is asked whether it has
the request (`find`). One it has goes on to its end, and what it gives stays in
the account ([freezing an account](account-freeze.md)).

The issuer's idempotency key names the conversion and the step, never
the event (`providerKey` in `src/server/providers/key.ts`):
`mint:<conversionId>` or `burn:<conversionId>`. A retry, or a requeue
under a new event, reaches the same request at the issuer, so nothing
is minted or burned twice.

Every handler locks the row `FOR UPDATE` and returns quietly when the
conversion has moved past its step. A poll that keeps failing is thrown
and ends up dead, where a person sees it: once the issuer has the
request, this side never gives up on it by itself. Polls come after 2,
2, 3, 5, 8, 12, 20, 30 and 45 seconds, then once a minute, for a day
at most (`CONVERSION_POLLING_MAX_AGE_MS`). The day is counted from
`polling_since`, set when the issuer takes the request, and not from
`created_at`, which the customer sees. A conversion still submitted
after that is no longer polled. It is left for a person and counted as
`stuck` in every run, as is one whose poll is held back by a dead
event.

A conversion whose `conversion.created` event dies stays `locked`, with
the money locked where the customer sees it. No sweeper looks at it,
since nothing is due before the issuer has the request: the dead event
is what a person sees. The retry window of the outbox is long, between
one and two hours, and requeueing the event picks the conversion up
where it stopped ([the runbook](../runbooks/stuck-background-work.md)).

## Limits

From $1.00 to $100,000.00, in whole cents, as constants in
`src/domain/conversions/conversion.ts`. A request outside them is
answered 422 on the `amount` field.

## API

| Method | Path                                 | Operation          | Needs              |
| ------ | ------------------------------------ | ------------------ | ------------------ |
| POST   | `/api/v1/conversions`                | `createConversion` | Capability convert |
| GET    | `/api/v1/conversions`                | `listConversions`  | A customer         |
| GET    | `/api/v1/conversions/{conversionId}` | `getConversion`    | A customer         |

The create route is idempotent with `resource: 'conversion'`: a replay
after the conversion failed answers 409 `IDEMPOTENCY_RESOURCE_CLOSED`,
never the old 201. It answers 409 `CONVERSION_INSUFFICIENT_FUNDS` when
the customer does not have that much available of what it takes. The
read route calls `kickBackgroundWork()` while the conversion is in
progress. The screen asks again every 2 seconds for the first minute
after its last step, then every 30, then every 60 (`pollInterval`),
stops once it is final or after a 4xx, and then loads the balances
again. A refresh that fails keeps the conversion on screen with a short
notice.

Outbox events: `conversion.created`, `conversion.poll`. Sweeper:
`conversions.poll`. Audit actions, one for every move a customer can
see: `conversions.conversion.requested`,
`conversions.conversion.submitted`, `conversions.conversion.confirmed`,
`conversions.conversion.failed`.

## In the ops console

Staff read conversions at `/ops/conversions` with `ops:orders:read`.
The Stuck view lists the conversions the sweeper counts under `stuck`,
by the same condition (`stuckConversions`), and each page shows the
journals, outbox events and audit trail
([docs/ops.md](../ops.md#conversions)).

Once the cause is fixed, an admin has the issuer asked about a conversion
past its day of polling, with **Ask the issuer again** on its page:
`POST /api/ops/v1/conversions/{conversionId}/poll-again`, operation
`pollConversionAgain`, with `ops:orders:resolve` and no code. It sets
`polling_since` to now, counts the next attempt and queues its
`conversion.poll` under `attempt:<n>`, as the sweeper would, so the
next run of background work asks the issuer. The attempt is never
reset: a key used before would append nothing. `created_at` stays as
the customer sees it, and no money moves. The audit row is
`conversions.conversion.polling_restarted`, at high severity, with the
person and their note.

## Requesting a conversion from server code

```ts
import { requestConversion } from '~server/conversions'
import { withTx } from '~server/db/client'

const conversion = await withTx(db, (tx) =>
  requestConversion(tx, {
    customerId: customer.id,
    direction: 'mint',
    usdAmount: 250_00n, // $250.00
    now: new Date(),
    actor: { type: 'system' },
    trigger: 'manual',
  })
)
// Then run background work, or let the next kick or tick move it along
```

It throws `ConversionRefusedError` when there is not enough to convert,
and leaves nothing behind when it does.

## Trying it

As Jordan Lee, with dollars from `pnpm persona:fund jordan 500`, open
`/app/convert`. A conversion shows as in progress for about 20 seconds,
the delay of the mock issuer, with the ACUSD on its way on the home page,
and then as done. An amount that ends in 13 cents is refused by the
issuer, and one that ends in 66 cents fails on chain after it was
accepted. Both give everything back.
