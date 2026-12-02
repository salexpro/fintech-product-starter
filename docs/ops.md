# The ops console

The ops console, under `/ops`, is where staff work: they review what a
check could not decide, look after money that is stuck, and read what
happened and why. Customers never see it. Every screen reads through
the same API as the rest of the product, and every action goes through
the same rules the server applies.

## Who can do what

Roles across the top, permissions down the side. The matrix is plain
data in `src/domain/authz/permissions.ts`, and
`src/domain/authz/authz.test.ts` spells it out, so a change to one has
to change the other.

| Permission              | Customer | Reviewer | Admin | Auditor | Why                                                                |
| ----------------------- | -------- | -------- | ----- | ------- | ------------------------------------------------------------------ |
| `ops:console:access`    | No       | Yes      | Yes   | Yes     | The console is for staff only                                      |
| `ops:users:read`        | No       | Yes      | Yes   | Yes     | Staff need to know who holds which role                            |
| `ops:roles:assign`      | No       | No       | Yes   | No      | A role change can grant every other permission                     |
| `ops:kyc:read`          | No       | Yes      | Yes   | Yes     | Identity reviews are a queue that reviewers work                   |
| `ops:kyc:decide`        | No       | Yes      | Yes   | No      | Deciding an identity check is a reviewer's daily work              |
| `ops:holds:read`        | No       | Yes      | Yes   | Yes     | Screening holds are a queue that reviewers work                    |
| `ops:holds:decide`      | No       | Yes      | Yes   | No      | Releasing or rejecting a hold is a reviewer's daily work           |
| `ops:transfers:read`    | No       | Yes      | Yes   | Yes     | A reviewer needs a transfer's story to decide a hold on it         |
| `ops:transfers:resolve` | No       | No       | Yes   | No      | Resolving a parked transfer moves or returns money outside a flow  |
| `ops:orders:read`       | No       | Yes      | Yes   | Yes     | Orders, fills and conversions explain a customer's balances        |
| `ops:orders:resolve`    | No       | No       | Yes   | No      | Ending an order at the broker releases money it locked             |
| `ops:outbox:read`       | No       | Yes      | Yes   | Yes     | A stuck record is often explained by a failed event                |
| `ops:outbox:manage`     | No       | No       | Yes   | No      | A requeue or a switch changes what background work does for all    |
| `ops:ledger:read`       | No       | Yes      | Yes   | Yes     | The journals are the final word on what money moved                |
| `ops:audit:read`        | No       | No       | Yes   | Yes     | The log shows what every member of staff did, reviewers among them |

Three rules hold the matrix together, and tests check each one:

- An auditor holds every permission that only reads, and none that
  writes (`WRITE_PERMISSIONS`).
- An admin holds everything a reviewer holds.
- The writes that move or return money, and the switches of background
  work, are for admins only.

Conversions are read with `ops:orders:read`: one area, two lists.

The console's actions that ask for a fresh code (see
[step-up.md](step-up.md)):

| Scope                  | Lasts | Covers    | For                                |
| ---------------------- | ----- | --------- | ---------------------------------- |
| `ops:hold:release`     | 600 s | Many      | Releasing a screening hold         |
| `ops:role:assign`      | 600 s | Many      | Changing a user's roles            |
| `ops:transfer:resolve` | 300 s | One write | Resolving a parked transfer        |
| `ops:order:resolve`    | 300 s | One write | Ending an order at the broker      |
| `ops:outbox:requeue`   | 600 s | Many      | Requeueing a dead event            |
| `ops:outbox:switch`    | 600 s | Many      | Turning an outbox switch on or off |

A permission says who may try. A gate says whether this person may
do it to this record now.

## Gates and actions

Every action on a record has a **gate**: a pure function from the
record, the person and their permissions to an answer per action. The
answer is `{ allowed: true }`, or `{ allowed: false, reason, message }`
with a stable code and one short sentence (`src/domain/ops/gate.ts`).

The server asks the gate before it acts, and refuses with the code. The
record's API response carries the answers as `actions`, so the screen
shows each button disabled with its reason instead of a button that
fails after a click. Both read the same function.

A gate is a list of rules, checked in order. The first that does not
pass is the answer. The shared helpers cover the usual three: the
person holds the permission, the record is in a state the action
accepts, and the person is not the customer the record belongs to.

The examples below use an invented record, a voucher, which the
product does not have, so they stay true whatever an area names its
own. The permission `ops:vouchers:manage` and the operation
`voidVoucher` are invented too.

```ts
export function voucherActionGate(input: VoucherGateInput) {
  return gateOf(VOUCHER_ACTIONS, () =>
    firstRefusal<VoucherGateReason>([
      needsState(
        { state: input.voucher.state, accepted: ['issued'] },
        'VOUCHER_NOT_ISSUED',
        'Only an issued voucher can be voided.'
      ),
      needsPermission(
        { permissions: input.permissions, permission: 'ops:vouchers:manage' },
        'VOUCHER_VOID_NOT_PERMITTED',
        'Your role can look at vouchers but cannot void them.'
      ),
      needsAnotherPerson(
        { actorId: input.actorId, ownerUserId: input.customerUserId },
        'VOUCHER_OWN_CUSTOMER',
        'This voucher is about your own account.'
      ),
    ])
  )
}
```

`actionGateSchemas` in `src/server/http/contracts/shared.ts` builds the
API schemas of a gate from its actions and reasons. The holds gate
(`src/domain/compliance/gate.ts`) is the worked example.

On the screen, `OpsActions` (`src/components/ops/OpsAction.tsx`) turns
the answers into buttons:

```tsx
<OpsActions
  record={voucher}
  refetch={refetch}
  focusOnClose={headingId}
  permission="ops:vouchers:manage"
  actions={[
    opsAction({
      id: 'void',
      label: 'Void',
      gate: voucher.actions.void,
      operationId: 'voidVoucher',
      confirm: {
        title: 'Void this voucher?',
        tone: 'danger',
        note: {
          label: 'Why',
          options: VOID_NOTES,
          missing: 'Choose why.',
        },
      },
      send: async (body, header) => {
        const { data } = await api.POST(VOID, {
          params: { path: { voucherId: voucher.id }, header },
          body,
        })
        if (!data) throw new Error('No answer')
        return data
      },
      onDone: (next) => queryClient.setQueryData(detail.queryKey, next),
      success: 'Voided. It can no longer be used.',
    }),
  ]}
/>
```

- A refused action is disabled, with the gate's sentence next to it.
- When the operation's route asks for step-up, the button is a
  `StepUpButton` and the code is asked for before anything is sent.
- The write carries `expectedVersion` and an idempotency key.
- Success shows only after the server answers. A stale copy loads the
  record again and says so. A business refusal shows the code's message
  and is not sent again ([docs/api.md](api.md#a-stale-row-is-not-a-business-refusal)).

`src/components/ops/holds/HoldActions.tsx` is the worked example.

## Adding a screen

Each area of the console adds its screens the same way.

1. **Permissions.** Use the ones above. A new one goes in
   `permissions.ts`, the matrix test and the table on this page.
2. **Contract and route.** A list takes `cursor` and `limit` and
   answers `nextCursor`, from the shared cursor codec
   (`src/server/http/cursor.ts`), in a fixed order chosen by the
   server. A record that people act on carries `version` and `actions`.
   A detail screen reads `postingsFor` (`src/server/ops`) and sends it
   with `ledgerPostingSchema`. It reads `auditTrail` with the caller's
   permissions and sends it as `auditTrail: auditTrailSchema.nullable()`:
   the trail is null for a role without `ops:audit:read`, such as a
   reviewer, since it shows what every member of staff did, and
   `truncated` says older rows were left out. The screen leaves the
   section out when it is null. See [api.md](api.md#adding-a-route).
3. **Tests of the route.** Add a sample to the table in
   `src/app/api/api.integration.test.ts`, which calls every route as
   every role, and remove the permissions your routes use from its
   `AWAITING_A_ROUTE` list.
4. **Query hook.** Next to the screen, with the query options and the
   types from `~lib/api/schema.gen`, as in
   `src/components/ops/holds/holds-query.ts`.
5. **Filters.** `defineUrlState` and `useUrlState` (`src/lib/url-state.ts`)
   keep them in the query string, each a schema of text or a number
   with a default. A yes or no filter is a string enum, since true and
   false do not come back from a URL as written. `FilterBar` and
   `CursorPager` in `src/components/data` show them, and the cursor
   stays in the URL.
   Keep the page before on screen while the next one loads
   (`placeholderData: keepPreviousData` on the query), and pass the
   pager `loading={query.isPending || query.isPlaceholderData}` and the
   table's id as `focusTarget`. Focus then moves to the new page once
   it shows, never to the old one or to a skeleton.
6. **List.** `DataTable` from the UI kit, with the row's link in its
   first cell. It turns each row into a card on a phone.
7. **Actions.** A gate in `src/domain`, its answers in the record, and
   `OpsActions` on the screen.
8. **Page and nav.** Replace the placeholder page under
   `src/app/(ops)/ops`. The link is in `src/components/ops/ops-nav.ts`
   already, behind the screen's read permission.

## Orders

`/ops/orders` lists the share orders of every customer, read with
`ops:orders:read`. It has two views:

- **Stuck**, the default, oldest first: the orders the sweeper leaves
  for a person, by the very condition it counts them with
  (`stuckOrders` in `src/server/orders/sweeper.ts`). That is an order
  the broker holds two days after it was placed
  (`ORDER_POLLING_MAX_AGE_MS`), shown as "Polling ended", and an order
  past its end that an unfinished event holds back, shown as "Held back
  by an event".
- **All**, newest first.

The filters, the view and the page are in the URL: state, side, share,
and an exact order id or customer id. Each row opens the order, with
its customer, fills and moves in words for ops. The journals of the
order and of each fill go only to a role that reads the ledger, its
outbox events only to one that reads the outbox, and its audit trail
only to one that reads the audit log.

A member of staff can be a customer too. Their own orders and
conversions do not exist to them in the console: they are left out of
every list, and the page and the actions of one answer 404, as for an
id that names nothing, before anything else is said about it.

**Cancel at the broker** is for an order the broker holds that the
sweeper has stopped asking about: two days after it was placed, or at
any age once a dead event holds it back, since the sweeper leaves such
an order alone and the cancel needs no event. A dead event that is
requeued later finds the order ended and does nothing. It needs `ops:orders:resolve`, a
fresh code for `ops:order:resolve` (single use), and a note from a
fixed list (`ORDER_CANCEL_NOTES`). The request asks the broker to
cancel under `order-cancel:<orderId>` and takes in its answer, with
`cancelAtBroker`, the function the customer's cancel and the end of a
market order use. So a cancel the broker already took is the same
cancel, a fill that came first stands and the order ends filled, and
what is left of the lock goes back to the customer. The broker is asked
in the request, under the order's lock: a dead event may hold the
order's later events back, so an event appended now would never run.

| Gate reason                   | Answer          | When                                               |
| ----------------------------- | --------------- | -------------------------------------------------- |
| `ORDER_NOT_OPEN`              | 409             | The order filled, was cancelled, rejected, expired |
| `ORDER_NOT_AT_BROKER`         | 409             | It is still `created`: requeue its first event     |
| `ORDER_STILL_POLLED`          | 409             | The sweeper still asks. The message says how long  |
| `ORDER_RESOLVE_NOT_PERMITTED` | 403 `FORBIDDEN` | The role cannot end orders                         |
| `ORDER_OWN_CUSTOMER`          | 404 first       | The order is on the person's own account           |

An answer to the cancel that is not final can be what the broker said
to an earlier cancel under the same key, so the request then asks the
broker where the order stands, with `getOrder`, and takes that in too.
An order the broker still holds stays open, and its page says to look
again later.

A call to the broker can fail: `ORDER_BROKER_UNAVAILABLE` (503) when it
did not answer, its deadline included, and sending again is safe, and
`ORDER_BROKER_REFUSED` (502) when it refused for good. Nothing is
changed here in either case. A failure to take the answer in is not
the broker's, and answers as any failure of the app does. The audit row of the action is
`orders.order.broker_cancel_sent`, at high severity, with the note. The
move and its own audit row are the ones any answer of the broker
makes. The customer sees the order cancelled, with no reason and no
word of who asked.

## Conversions

`/ops/conversions` lists the conversions of every customer, read with
`ops:orders:read` as well. Its stuck view has the conversions the
sweeper leaves for a person (`stuckConversions` in
`src/server/conversions/sweeper.ts`): submitted and polled for a day
from `polling_since` (`CONVERSION_POLLING_MAX_AGE_MS`), or held back by
a dead event. The filters are state, direction, and an exact
conversion id or customer id.

**Poll again** is for a submitted conversion past its day of polling,
once the cause is fixed. It needs `ops:orders:resolve` and a note from
a fixed list (`CONVERSION_POLL_NOTES`), and no code: it moves no money.
It sets `polling_since` to now and queues the first poll itself, keyed
by the next attempt, so the next run of background work asks the
issuer, and the sweeper goes on for up to a day. `created_at`, the date
the customer sees, is left alone.

| Gate reason                        | Answer          | When                                                    |
| ---------------------------------- | --------------- | ------------------------------------------------------- |
| `CONVERSION_NOT_SUBMITTED`         | 409             | It is locked, confirmed or failed                       |
| `CONVERSION_HELD_BACK`             | 409             | An event of it is dead: requeue it from the outbox      |
| `CONVERSION_CHECK_RUNNING`         | 409             | An event of it is still being tried: wait for it to end |
| `CONVERSION_STILL_POLLED`          | 409             | The sweeper still asks. The message says how long       |
| `CONVERSION_RESOLVE_NOT_PERMITTED` | 403 `FORBIDDEN` | The role cannot act on conversions                      |
| `CONVERSION_OWN_CUSTOMER`          | 404 first       | The conversion is on the person's own account           |

The outbox handles the events of a conversion one at a time, so a
poll queued behind a dead event would never run, and one queued behind
an event still being tried would run right after it. The gate reads
the conversion's events under its lock, with the sweeper's own
condition (`noUnfinishedEvent`). A conversion held back by a dead
event is shown as "Held back by an event", also once it is past its
day of polling.

Its audit row is `conversions.conversion.polling_restarted`, at high
severity, with the note.
