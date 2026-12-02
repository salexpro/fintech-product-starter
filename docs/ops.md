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

## Background work, the ledger and the audit log

The System group of the nav: three screens that explain what happened
to a record when its own screen does not.

| Screen        | What it shows                                              | Reads with        | Changes                                              |
| ------------- | ---------------------------------------------------------- | ----------------- | ---------------------------------------------------- |
| `/ops/outbox` | How the outbox stands, the switches, the events, one event | `ops:outbox:read` | A requeue and the switches, with `ops:outbox:manage` |
| `/ops/ledger` | Whether the ledger balances, the journals, one journal     | `ops:ledger:read` | Nothing                                              |
| `/ops/audit`  | The audit log, a row and the plain fields it changed       | `ops:audit:read`  | Nothing                                              |

The routes are in `src/server/http/contracts/ops-system.ts`, and what
they read is in `src/server/outbox/ops-*.ts`,
`src/server/ledger/ops-ledger.ts` and `src/server/audit/ops-*.ts`.

### The outbox

`GET /api/ops/v1/outbox/summary` counts the events by status and by
type, says how long the oldest pending event has waited, and lists the
switches. The events come dead first, then oldest first, in the order
they were appended, with filters for status (every event that is not
done by default), type and record. An event's page has its record,
with a link to the record's page when it has one, its attempts, its
last error as the drain wrote it (`describeError`: the cause first,
never a query's parameters), the ids of its payload and nothing else
of it, and the audit rows about it for a role that reads the log.

**Requeue.** `POST /api/ops/v1/outbox/events/{eventId}/requeue` puts a
dead event back through `requeueDead`, which also frees the events of
its record that wait behind it, and writes the audit row at high
severity with the note. It needs a fresh code for
`ops:outbox:requeue`. The screen says before the click that a requeue
without a fix uses another set of attempts, an hour or two of them
([ADR 0006](adr/0006-postgres-outbox.md)), and the event dies again.

**The version of an event.** `outbox_events` has no row version: the
drain updates those rows all the time, and a trigger there would only
add writes. An event's `version` stands in for one, from what moves
it: a drain changes its attempts and status, and a requeue starts its
attempts again and adds one to `requeues`, a column nothing else
writes. The number is

    requeues × 4 × (maxAttempts + 1) + attempts × 4 + rank + 1

with the rank 0 for pending, 1 for processing, 2 for done and 3 for
dead, and `maxAttempts` the type's. A dead event that used 33 attempts
and was never requeued is 136. Requeued, it is 137, and if it dies
again after 33 attempts it is 272, not 136: every number after a
requeue is above every one before it. So a person whose copy was taken
before someone else's requeue is refused, even when the event died
again exactly as it was, and a retry of their request is a new
request, not the stored answer of the first. Within one set of
attempts it is not a counter, since a retry takes an event from
processing back to pending, but each pair of attempts and status has
its own number. The route reads it under the event's row lock, and an
old copy is 409 `STALE_RECORD`. The event's page says how often it was
requeued before.

**Switches.** `GET /api/ops/v1/switches` lists the emergency stop
(`outbox_paused`) and one pause per type that has a handler
(`outbox_handler_paused:<type>`). `PUT /api/ops/v1/switches/{key}`
sets one through `setSwitch`, with `{ value, note, expectedVersion }`
and a fresh code for `ops:outbox:switch`. `system_switches` has a real
row version. A switch nobody has set has no row, and its version is 0
until the first change. A key the code does not know is 404
`OUTBOX_SWITCH_UNKNOWN`: a switch nothing reads would seem to do
something and do nothing. Turning the emergency stop on asks for a
confirm that says what stops.

While the emergency stop is on, every page of the console shows a
banner at the top. The layout reads the switch for the first paint,
and the banner's query keeps it current.

The gate of both actions is `src/domain/outbox/ops-gate.ts`: the event
is dead, its type has a handler in this version (a drain never claims
an event without one, so a requeue would leave it pending for ever:
409 `OUTBOX_EVENT_NOT_HANDLED`), the key is known, and the person holds
`ops:outbox:manage`. The notes are fixed lists there too.

### The ledger

`GET /api/ops/v1/ledger/health` is `health()` in words: balanced or
not, each asset or journal that does not balance, and each balance the
cache (`ledger_balances`) holds that its entries disagree with, the
amounts as decimal strings that can be below zero. `health()` lists at
most 100 journals and 100 balances, so a full list is counted as "at
least 100" in the summary. Every asset is listed. It reads every
entry, so the screen asks for it when it opens and when a person
presses Check again, not each time the window takes focus. The
journals come newest first, with filters for the kind (one kind with
its reverts, or the first words of a kind, such as `deposit` or
`conversion.mint`), the reference and an account. A journal's page
has its entries in words, the journal it undoes and the one that
undid it.

### The audit log

`GET /api/ops/v1/audit` lists the log newest first, in the order rows
were written. Each filter narrows it: who acted (a kind of actor, or
one person by id), the action, the kind of record and its id, a
severity and the ones above it, and a time range. A row's page shows
its fields through `auditChanges`, the same allow list a record's
audit trail uses, so no provider answer, error or nested value is
shown. The screen turns its time choices into a start time when it
asks, and the person who acted comes from the link on a row's page.

The outbox and the audit log order rows by a bigint id. The shared
cursor names a row by a time and a UUID, so their cursors write the id
as the hex digits of one (`src/server/audit/ops-cursor.ts`).
