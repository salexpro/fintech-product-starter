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

## Home

`/ops` is where a shift starts: one card for each count the person's
roles read, with how much waits for a person, how long the oldest has
waited where that helps, and a link to the queue. Above the cards it
says whether the emergency stop is on.

`GET /api/ops/v1/overview` (`getOpsOverview`) needs
`ops:console:access`. Each count needs its area's read permission as
well, and is left out of the answer without it. Each is counted by the
area's own function, so the home never disagrees with the list it
links to, or with the `stuck` a run of background work reports:

| Card              | Counted by                                                                       | Needs                |
| ----------------- | -------------------------------------------------------------------------------- | -------------------- |
| Identity reviews  | `countReviewQueue`, as the queue lists them                                      | `ops:kyc:read`       |
| Holds             | `countOpenHolds`, as the holds list shows them                                   | `ops:holds:read`     |
| Parked transfers  | Transfers in `parked`, as the list shows them, and `stuckTransfers` for the rest | `ops:transfers:read` |
| Dead events       | Outbox events with the status `dead`                                             | `ops:outbox:read`    |
| Stuck orders      | `countStuck` of the order sweeper                                                | `ops:orders:read`    |
| Stuck conversions | `countStuck` of the conversion sweeper                                           | `ops:orders:read`    |
| Emergency stop    | The `outbox_paused` switch, and when it last changed                             | The console          |

- The queues and the parked transfers leave out what is about the
  person asking, as their lists do, oldest age included, so a member of
  staff who is also a customer sees fewer.
- The parked card also says how many more transfers the sweeper counts
  as stuck: those behind a dead event, or with an answer that cannot be
  read. That is the sweeper's `stuck` less every parked transfer,
  whoever it is about, so it never disagrees with a run of background
  work.
- The emergency stop is for everyone who opens the console, since it
  changes what every area does.
- The screen asks again every 30 seconds while it is open.

## Identity reviews

An application the provider could not decide waits for a reviewer. The
flow is in [flows/onboarding.md](flows/onboarding.md).

| Route                                                        | Operation              | Permission       | Step-up |
| ------------------------------------------------------------ | ---------------------- | ---------------- | ------- |
| `GET /api/ops/v1/kyc/applications`                           | `listKycReviewQueue`   | `ops:kyc:read`   | None    |
| `GET /api/ops/v1/kyc/applications/{applicationId}`           | `getKycApplication`    | `ops:kyc:read`   | None    |
| `POST /api/ops/v1/kyc/applications/{applicationId}/decision` | `decideKycApplication` | `ops:kyc:decide` | None    |

**The list**, `/ops/kyc`, is the queue by default: the applications in
review, the longest waiting first. The filter bar shows one other
state, or All, the newest application first, and finds one application
by its exact id within the state chosen. The cursor pager moves through
the pages, and the filters and the cursor are in the query string. The
API sends 100 a page when it is not asked for fewer, as it did before
it had pages, and the screen asks for 25. An application about the
person asking is never listed, whatever their role.

**One application**, `/ops/kyc/[applicationId]`, shows:

- who applied, as they signed in;
- the answers they gave, each in words;
- what the provider found, in words: why it came to a reviewer, and
  the provider's own words when they were not a code the product knows.
  Never the provider's raw answer, which the API does not carry;
- every move, with why and who made it;
- the audit trail, for the roles that read the audit log;
- Approve and Reject, through `OpsActions`. Approve asks to confirm,
  since it verifies the customer at once. Reject asks for a reason from
  `DECLINE_REASONS`, and each option says whether the person may apply
  again.

**The gate** is `kycActionGate` in `src/domain/onboarding/ops-gate.ts`:

| Code                            | When                                  | The API answers |
| ------------------------------- | ------------------------------------- | --------------- |
| `KYC_APPLICATION_NOT_IN_REVIEW` | The application does not wait for one | 409             |
| `KYC_DECIDE_NOT_PERMITTED`      | The role cannot decide applications   | 403 `FORBIDDEN` |
| `KYC_OWN_APPLICATION`           | The application is the person's own   | 404 `NOT_FOUND` |

A decision locks the row first. An application of the person's own is
then 404, as for an id that does not exist, before anything else is
said, and the code goes in an audit row only. Then the version is
compared (409 `STALE_RECORD`), and then the gate is asked with the
roles read again under the lock.

**No step-up.** Deciding an identity check moves no money. An approval
lets the customer start to move money, and each of those movements has
its own checks: a withdrawal asks the customer for a fresh code, and
screening can hold it. A reject is final for the application, and the
customer can apply again when its reason allows. So the decision asks
for the reviewer's permission and the gate, and not for a code. A
decision appends no outbox event, so there is no background work to
kick.

## Holds

The flow is in [flows/screening-holds.md](flows/screening-holds.md),
with the gate and who may do what.

- `/ops/holds` lists the holds with `DataTable`, the filter bar and the
  cursor pager. The filters are the state (open, the default, decided,
  released or rejected) and the reason. Open holds come oldest first,
  decided ones newest decision first. `GET /api/ops/v1/holds` takes
  `reason` next to `state`, and its cursor names both.
- `/ops/holds/[holdId]` decides the hold through `OpsActions`, and
  shows its audit trail to the roles that read the audit log. The
  release and reject answers carry the trail too.
