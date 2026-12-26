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

| Permission                 | Customer | Reviewer | Admin | Auditor | Why                                                                                |
| -------------------------- | -------- | -------- | ----- | ------- | ---------------------------------------------------------------------------------- |
| `ops:console:access`       | No       | Yes      | Yes   | Yes     | The console is for staff only                                                      |
| `ops:users:read`           | No       | Yes      | Yes   | Yes     | Staff need to know who holds which role                                            |
| `ops:roles:assign`         | No       | No       | Yes   | No      | A role change can grant every other permission                                     |
| `ops:customers:read`       | No       | Yes      | Yes   | Yes     | Somebody who calls has to be found, with everything about them                     |
| `ops:customers:freeze`     | No       | Yes      | Yes   | No      | It only stops money, and cannot wait for an admin                                  |
| `ops:customers:unfreeze`   | No       | No       | Yes   | No      | An admin asks, and somebody else approves: money can leave again                   |
| `ops:second-factor:remove` | No       | No       | Yes   | No      | An admin asks, and somebody else approves: a password is enough to get in after it |
| `ops:kyc:read`             | No       | Yes      | Yes   | Yes     | Identity reviews are a queue that reviewers work                                   |
| `ops:kyc:decide`           | No       | Yes      | Yes   | No      | Deciding an identity check is a reviewer's daily work                              |
| `ops:kyb:read`             | No       | Yes      | Yes   | Yes     | Business reviews are a queue that reviewers work                                   |
| `ops:kyb:decide`           | No       | Yes      | Yes   | No      | Deciding on a business is a reviewer's daily work                                  |
| `ops:holds:read`           | No       | Yes      | Yes   | Yes     | Screening holds are a queue that reviewers work                                    |
| `ops:holds:decide`         | No       | Yes      | Yes   | No      | Releasing or rejecting a hold is a reviewer's daily work                           |
| `ops:travel-rule:read`     | No       | Yes      | Yes   | Yes     | Travel Rule reviews are a queue that reviewers work. No names                      |
| `ops:travel-rule:decide`   | No       | Yes      | Yes   | No      | Deciding a record is a reviewer's work, and takes the names in it                  |
| `ops:transfers:read`       | No       | Yes      | Yes   | Yes     | A reviewer needs a transfer's story to decide a hold on it                         |
| `ops:transfers:resolve`    | No       | No       | Yes   | No      | Resolving a parked transfer moves or returns money outside a flow                  |
| `ops:orders:read`          | No       | Yes      | Yes   | Yes     | Orders, fills and conversions explain a customer's balances                        |
| `ops:orders:resolve`       | No       | No       | Yes   | No      | Ending an order at the broker releases money it locked                             |
| `ops:recon:read`           | No       | Yes      | Yes   | Yes     | A difference with the bank explains a parked or missing movement                   |
| `ops:recon:resolve`        | No       | No       | Yes   | No      | Ending a break ends the work on a difference with the bank                         |
| `ops:approvals:read`       | No       | Yes      | Yes   | Yes     | Requests for a second person are a queue for all who approve                       |
| `ops:approvals:decide`     | No       | Yes      | Yes   | No      | One admin and one reviewer are enough for two people                               |
| `ops:limits:read`          | No       | Yes      | Yes   | Yes     | How much a customer may move explains why a payment was refused                    |
| `ops:limits:change`        | No       | No       | Yes   | No      | A higher level lets more money leave from then on                                  |
| `ops:outbox:read`          | No       | Yes      | Yes   | Yes     | A stuck record is often explained by a failed event                                |
| `ops:outbox:manage`        | No       | No       | Yes   | No      | A requeue or a switch changes what background work does for all                    |
| `ops:ledger:read`          | No       | Yes      | Yes   | Yes     | The journals are the final word on what money moved                                |
| `ops:audit:read`           | No       | No       | Yes   | Yes     | The log shows what every member of staff did, reviewers among them                 |
| `ops:alerts:read`          | No       | Yes      | Yes   | Yes     | Everyone on staff can see what is wrong and who has it                             |
| `ops:alerts:take`          | No       | Yes      | Yes   | No      | Taking an alert says who is on it. It ends nothing                                 |
| `ops:integrations:read`    | No       | No       | Yes   | Yes     | Keys and webhooks are about other systems, not a reviewer's queues                 |
| `ops:integrations:manage`  | No       | No       | Yes   | No      | A key reads every transfer, and an endpoint decides where facts go                 |

Three rules hold the matrix together, and tests check each one:

- An auditor holds every permission that only reads, and none that
  writes (`WRITE_PERMISSIONS`).
- An admin holds everything a reviewer holds.
- The writes that move or return money outside a flow, resolving a
  parked transfer and ending an order at the broker, ending a
  reconciliation break, a customer's limits, and the switches of
  background work, are for admins only. A reviewer's release of a hold, or
  approval of a Travel Rule record, sends a withdrawal on within its flow,
  and asks for a fresh code. From a set amount on a release, an approval and
  the end of a parked transfer take two people, and a reviewer may be the
  second one ([flows/second-approval.md](flows/second-approval.md)).

Conversions are read with `ops:orders:read`: one area, two lists.

The console's actions that ask for a fresh code (see
[step-up.md](step-up.md)):

| Scope                      | Lasts | Covers      | For                                                |
| -------------------------- | ----- | ----------- | -------------------------------------------------- |
| `ops:hold:release`         | 300 s | One request | Releasing a screening hold                         |
| `ops:travel-rule:approve`  | 300 s | One request | Approving a Travel Rule record                     |
| `ops:approval:decide`      | 300 s | One request | Approving what another person asked for            |
| `ops:role:assign`          | 300 s | One request | Changing a user's roles                            |
| `ops:transfer:resolve`     | 300 s | One request | Resolving a parked transfer                        |
| `ops:order:resolve`        | 300 s | One request | Ending an order at the broker                      |
| `ops:limits:change`        | 300 s | One request | Changing how much a customer may move              |
| `ops:customer:freeze`      | 300 s | One request | Freezing an account                                |
| `ops:customer:unfreeze`    | 300 s | One request | Asking to let a frozen account go on               |
| `ops:second-factor:remove` | 300 s | One request | Asking to take a customer's second factor away     |
| `ops:outbox:requeue`       | 300 s | One request | Requeueing a dead event                            |
| `ops:recon:resolve`        | 600 s | Many        | Ending a reconciliation break                      |
| `ops:outbox:switch`        | 600 s | Many        | Turning an outbox switch on or off                 |
| `api_key:create`           | 300 s | Many        | Making an API key                                  |
| `api_key:rotate`           | 300 s | Many        | Rotating the secret of an API key                  |
| `webhook:manage`           | 300 s | Many        | Adding a webhook endpoint, or a new secret for one |

A code for one request is for this record, at the version on the screen,
and for nothing else. The dialog that asks for it says what it is for: how
much, whose and why (`approving` in `src/lib/auth/with-step-up.ts`).

A member of staff who got back into their own account a short while ago can look
at everything and freeze an account. Whatever else the console changes is closed
to them for `RECOVERY_HOLD_HOURS`, with a code or without one. The answer is 403
`RECOVERY_HOLD` ([recovery](auth/recovery.md)).

A permission says who may try. A gate says whether this person may
do it to this record now.

## Every route of the console

In the order of the nav. Each needs the permission shown. A write
takes an `Idempotency-Key` and the `expectedVersion` of the record, and
one with a step-up scope asks for a fresh code first
([step-up.md](step-up.md)).

| Route                                                          | Operation                  | Permission                 | Step-up                    |
| -------------------------------------------------------------- | -------------------------- | -------------------------- | -------------------------- |
| `GET /api/ops/v1/overview`                                     | `getOpsOverview`           | `ops:console:access`       | None                       |
| `GET /api/ops/v1/overview/money`                               | `getOpsMoney`              | `ops:console:access`       | None                       |
| `GET /api/ops/v1/kyc/applications`                             | `listKycReviewQueue`       | `ops:kyc:read`             | None                       |
| `GET /api/ops/v1/kyc/applications/{applicationId}`             | `getKycApplication`        | `ops:kyc:read`             | None                       |
| `POST /api/ops/v1/kyc/applications/{applicationId}/decision`   | `decideKycApplication`     | `ops:kyc:decide`           | None                       |
| `GET /api/ops/v1/kyb/applications`                             | `listKybApplications`      | `ops:kyb:read`             | None                       |
| `GET /api/ops/v1/kyb/applications/{applicationId}`             | `getKybApplication`        | `ops:kyb:read`             | None                       |
| `POST /api/ops/v1/kyb/applications/{applicationId}/decision`   | `decideKybApplication`     | `ops:kyb:decide`           | None                       |
| `GET /api/ops/v1/holds`                                        | `listHolds`                | `ops:holds:read`           | None                       |
| `GET /api/ops/v1/holds/{holdId}`                               | `getHold`                  | `ops:holds:read`           | None                       |
| `POST /api/ops/v1/holds/{holdId}/release`                      | `releaseHold`              | `ops:holds:decide`         | `ops:hold:release`         |
| `POST /api/ops/v1/holds/{holdId}/reject`                       | `rejectHold`               | `ops:holds:decide`         | None                       |
| `GET /api/ops/v1/travel-rule`                                  | `listTravelRule`           | `ops:travel-rule:read`     | None                       |
| `GET /api/ops/v1/travel-rule/{transferId}`                     | `getTravelRule`            | `ops:travel-rule:read`     | None                       |
| `POST /api/ops/v1/travel-rule/{transferId}/approve`            | `approveTravelRule`        | `ops:travel-rule:decide`   | `ops:travel-rule:approve`  |
| `POST /api/ops/v1/travel-rule/{transferId}/reject`             | `rejectTravelRule`         | `ops:travel-rule:decide`   | None                       |
| `POST /api/ops/v1/travel-rule/{transferId}/ask-again`          | `askTravelRuleAgain`       | `ops:travel-rule:decide`   | None                       |
| `GET /api/ops/v1/approvals`                                    | `listApprovals`            | `ops:approvals:read`       | None                       |
| `GET /api/ops/v1/approvals/{approvalId}`                       | `getApproval`              | `ops:approvals:read`       | None                       |
| `POST /api/ops/v1/approvals/{approvalId}/approve`              | `approveApproval`          | `ops:approvals:decide`     | `ops:approval:decide`      |
| `POST /api/ops/v1/approvals/{approvalId}/decline`              | `declineApproval`          | `ops:approvals:decide`     | None                       |
| `GET /api/ops/v1/transfers`                                    | `listOpsTransfers`         | `ops:transfers:read`       | None                       |
| `GET /api/ops/v1/transfers/{transferId}`                       | `getOpsTransfer`           | `ops:transfers:read`       | None                       |
| `POST /api/ops/v1/transfers/{transferId}/resolve`              | `resolveTransfer`          | `ops:transfers:resolve`    | `ops:transfer:resolve`     |
| `GET /api/ops/v1/customers/{customerId}/limits`                | `getCustomerLimits`        | `ops:limits:read`          | None                       |
| `POST /api/ops/v1/customers/{customerId}/level`                | `changeCustomerLevel`      | `ops:limits:change`        | `ops:limits:change`        |
| `GET /api/ops/v1/reconciliation/statements`                    | `listReconStatements`      | `ops:recon:read`           | None                       |
| `GET /api/ops/v1/reconciliation/statements/{statementId}`      | `getReconStatement`        | `ops:recon:read`           | None                       |
| `GET /api/ops/v1/reconciliation/breaks`                        | `listReconBreaks`          | `ops:recon:read`           | None                       |
| `GET /api/ops/v1/reconciliation/breaks/{breakId}`              | `getReconBreak`            | `ops:recon:read`           | None                       |
| `POST /api/ops/v1/reconciliation/breaks/{breakId}/resolve`     | `resolveReconBreak`        | `ops:recon:resolve`        | `ops:recon:resolve`        |
| `GET /api/ops/v1/orders`                                       | `listOpsOrders`            | `ops:orders:read`          | None                       |
| `GET /api/ops/v1/orders/{orderId}`                             | `getOpsOrder`              | `ops:orders:read`          | None                       |
| `POST /api/ops/v1/orders/{orderId}/cancel-at-broker`           | `cancelOrderAtBroker`      | `ops:orders:resolve`       | `ops:order:resolve`        |
| `GET /api/ops/v1/conversions`                                  | `listOpsConversions`       | `ops:orders:read`          | None                       |
| `GET /api/ops/v1/conversions/{conversionId}`                   | `getOpsConversion`         | `ops:orders:read`          | None                       |
| `POST /api/ops/v1/conversions/{conversionId}/poll-again`       | `pollConversionAgain`      | `ops:orders:resolve`       | None                       |
| `GET /api/ops/v1/customers`                                    | `listOpsCustomers`         | `ops:customers:read`       | None                       |
| `POST /api/ops/v1/customers/search`                            | `searchOpsCustomers`       | `ops:customers:read`       | None                       |
| `GET /api/ops/v1/customers/{customerId}`                       | `getOpsCustomer`           | `ops:customers:read`       | None                       |
| `POST /api/ops/v1/customers/{customerId}/freeze`               | `freezeCustomer`           | `ops:customers:freeze`     | `ops:customer:freeze`      |
| `POST /api/ops/v1/customers/{customerId}/unfreeze`             | `unfreezeCustomer`         | `ops:customers:unfreeze`   | `ops:customer:unfreeze`    |
| `POST /api/ops/v1/customers/{customerId}/second-factor/remove` | `removeSecondFactor`       | `ops:second-factor:remove` | `ops:second-factor:remove` |
| `GET /api/ops/v1/alerts`                                       | `listAlerts`               | `ops:alerts:read`          | None                       |
| `GET /api/ops/v1/alerts/watch`                                 | `getAlertWatch`            | `ops:alerts:read`          | None                       |
| `POST /api/ops/v1/alerts/{alertId}/take`                       | `takeAlert`                | `ops:alerts:take`          | None                       |
| `GET /api/ops/v1/outbox/summary`                               | `getOutboxSummary`         | `ops:outbox:read`          | None                       |
| `GET /api/ops/v1/outbox/events`                                | `listOutboxEvents`         | `ops:outbox:read`          | None                       |
| `GET /api/ops/v1/outbox/events/{eventId}`                      | `getOutboxEvent`           | `ops:outbox:read`          | None                       |
| `POST /api/ops/v1/outbox/events/{eventId}/requeue`             | `requeueOutboxEvent`       | `ops:outbox:manage`        | `ops:outbox:requeue`       |
| `GET /api/ops/v1/switches`                                     | `listOutboxSwitches`       | `ops:outbox:read`          | None                       |
| `PUT /api/ops/v1/switches/{key}`                               | `setOutboxSwitch`          | `ops:outbox:manage`        | `ops:outbox:switch`        |
| `GET /api/ops/v1/ledger/health`                                | `getLedgerHealth`          | `ops:ledger:read`          | None                       |
| `GET /api/ops/v1/ledger/journals`                              | `listJournals`             | `ops:ledger:read`          | None                       |
| `GET /api/ops/v1/ledger/journals/{journalId}`                  | `getJournal`               | `ops:ledger:read`          | None                       |
| `GET /api/ops/v1/audit`                                        | `listAuditEntries`         | `ops:audit:read`           | None                       |
| `GET /api/ops/v1/audit/{auditId}`                              | `getAuditEntry`            | `ops:audit:read`           | None                       |
| `GET /api/ops/v1/users`                                        | `listUsers`                | `ops:users:read`           | None                       |
| `POST /api/ops/v1/users/{userId}/roles`                        | `assignRoles`              | `ops:roles:assign`         | `ops:role:assign`          |
| `GET /api/ops/v1/api-keys`                                     | `listApiKeys`              | `ops:integrations:read`    | None                       |
| `GET /api/ops/v1/api-keys/{keyId}`                             | `getApiKey`                | `ops:integrations:read`    | None                       |
| `POST /api/ops/v1/api-keys`                                    | `createApiKey`             | `ops:integrations:manage`  | `api_key:create`           |
| `POST /api/ops/v1/api-keys/{keyId}/rotate`                     | `rotateApiKey`             | `ops:integrations:manage`  | `api_key:rotate`           |
| `POST /api/ops/v1/api-keys/{keyId}/revoke`                     | `revokeApiKey`             | `ops:integrations:manage`  | None                       |
| `GET /api/ops/v1/webhooks`                                     | `listWebhookEndpoints`     | `ops:integrations:read`    | None                       |
| `GET /api/ops/v1/webhooks/{endpointId}`                        | `getWebhookEndpoint`       | `ops:integrations:read`    | None                       |
| `POST /api/ops/v1/webhooks`                                    | `createWebhookEndpoint`    | `ops:integrations:manage`  | `webhook:manage`           |
| `POST /api/ops/v1/webhooks/{endpointId}/rotate-secret`         | `rotateWebhookSecret`      | `ops:integrations:manage`  | `webhook:manage`           |
| `POST /api/ops/v1/webhooks/{endpointId}/status`                | `setWebhookEndpointStatus` | `ops:integrations:manage`  | None                       |
| `GET /api/ops/v1/webhooks/{endpointId}/deliveries`             | `listWebhookDeliveries`    | `ops:integrations:read`    | None                       |
| `GET /api/ops/v1/webhook-deliveries/{deliveryId}`              | `getWebhookDelivery`       | `ops:integrations:read`    | None                       |
| `POST /api/ops/v1/webhook-deliveries/{deliveryId}/send-again`  | `sendWebhookAgain`         | `ops:integrations:manage`  | None                       |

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
accepts, and the person is not the customer the record belongs to. In
demo mode a gate on a record a customer made asks one more, last: the
caller's browser made it (`needsSameTour`, see
[docs/demo.md](demo.md#each-tour-belongs-to-its-browser)).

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

## What every screen shares

- **Lists.** Each is a `DataTable` in a fixed order the server
  chooses, with the filter bar on one line above it and the cursor pager
  below. The view, the filters and the page are in the query string, so
  Back and Forward step through them and a link opens the same page.
  While the next page loads, the one before stays on screen, a little
  fainter, and the pager says it is loading. Every row is one line. The
  amounts of a column have their decimal marks under each other, an id or
  a reference is short and is copied whole (`ShortId`), and a cell with
  nothing to say is empty. A queue says how long each has waited, with
  the time in the title. On a phone a row is a card.
- **Names of customers.** The lists of transfers, orders, conversions and
  approvals say whose record each row is: the approved legal name of a
  business, or the name a person signs in with (`customerNames` in
  `src/server/ops/people.ts`). The id is in the title. Wherever the console
  names a customer, the name leads to [their page](#customers), which has the
  way on to all their transfers, orders and conversions. A name is personal
  data. A list has it
  only where its permission also opens the page of a record, which names
  the customer, so nobody reads a name in a list that they could not read
  one click further. Travel Rule records are kept more closely. The name in
  that list is the one the record holds, and only a role that decides these
  records reads it. The others see the id.
- **A person's own records.** A member of staff can be a customer too.
  Their own records do not exist to them in the console: their customer
  record, its identity and business applications, holds, transfers, orders,
  conversions and withdrawal addresses, its ledger account and every
  journal with an entry on it, and the bank lines and reconciliation
  breaks about its transfers and orders. The conditions are in
  `src/server/ops/own-records.ts`:
  - the lists of holds, Travel Rule records, transfers, orders and
    conversions, and their counts on the home, leave them out
    (`notOwnedBy`), and so do the identity and business review queues and
    their counts, through their join on the customer;
  - the figures of money on the home leave them out too, those of
    yesterday and every bar of the chart among them;
  - the outbox list, its summary counts and the home's dead events
    leave out the events of those records (`eventNotAboutViewer`);
  - the audit log leaves out a row whose record is one of them, whose
    record is an outbox event of one of them, or that stores their
    customer id, also for rows written before this rule
    (`auditRowNotAboutViewer`);
  - the journals list leaves out a journal with an entry on their
    account (`journalNotAboutViewer`). The ledger's health reads the
    whole ledger and stays as it is.

  Alerts are the exception. The same message goes to a chat that all of
  them read, so one about a queue is there for everyone, also when the
  only record in it is the reader's own. It says neither how many wait nor
  since when.

  The page and the action of one answer 404, as for an id that names
  nothing, before anything else is said about it. Each gate of a
  customer's record keeps an own-record rule as its last, which a route
  never reaches.

- **A detail page** (`RecordPage` in `src/components/ops/record`) reads in
  one order: what it is, how much and whose, and where it stands; what can
  be done, while something can; what matters for that; the customer and the
  facts to look up; and at the end the past: the timeline, the postings,
  the outbox events and the audit trail, each part it has. Words come
  first, and a code stands small beside them (`InWords`). A value the
  record does not have leaves its line out. The postings go only to a role
  that reads the ledger, the events only to one that reads the outbox, and
  the audit trail only to one that reads the audit log. The others see one
  line that says so. The audit trail is the same card on every page
  (`src/components/ops/AuditTrail.tsx`). An event's last error is in
  words, and a failed provider call reads as a sentence with its code,
  such as "The call to the bank failed (timeout).", never as what the
  provider said (`lastErrorInWords` in `src/domain/outbox/last-error.ts`).
- **An action** is a button of `OpsActions`, disabled with the gate's
  sentence when the server would refuse it. A note comes from a fixed
  list. A stale copy loads the record again and says what changed, that
  the latest version is shown, and what is left to do. The actions sit
  in an `ActionsSection` (`src/components/ops/ActionsSection.tsx`):
  when an answer closes the button that had focus, focus moves to its
  heading, so the answer said next to the buttons is on screen, on a
  phone too.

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
   `truncated` says older rows were left out. The screen shows it with
   `AuditTrail` (`src/components/ops/AuditTrail.tsx`), which says in one
   line that the role does not read the log when it is null. See
   [api.md](api.md#adding-a-route).
3. **Tests of the route.** Add a sample to the table in
   `src/app/api/api.integration.test.ts`, which calls every route as
   every role, and fails while a permission has no route.
4. **Query hook.** Next to the screen, with the query options and the
   types from `~lib/api/schema.gen`, as in
   `src/components/ops/holds/holds-query.ts`.
5. **Filters.** `defineUrlState` and `useUrlState` (`src/lib/url-state.ts`)
   keep them in the query string, each a schema of text or a number
   with a default. A yes or no filter is a string enum, since true and
   false do not come back from a URL as written. `FilterBar` and
   `CursorPager` in `src/components/data` show them, and the cursor
   stays in the URL. What can be a name or an email address does not go
   there: `CustomersList` shows how to leave it out.
   Keep the page before on screen while the next one loads
   (`placeholderData: keepPreviousData` on the query), but not across a
   filter that changes the columns, as `ApprovalsQueue` does it. Focus moves
   to the new page once it shows, never to the old one or to a skeleton:
   `RecordTable` tells the pager when that is.
6. **List.** `RecordTable` (`src/components/data`) puts the pager, the
   error with its retry and a word about rows that are not new around a
   `DataTable` of the UI kit. The row's link is in its first cell, and an
   amount is a column of its own kind (`amount`). `ListPage` and `Toolbar`
   (`src/components/ops/ListPage.tsx`) are the page around it, and
   `CustomerName`, `Waited` and `RowLink` in `list-parts.tsx` are what the
   rows share.
7. **Actions.** A gate in `src/domain`, its answers in the record, and
   `OpsActions` on the screen, in an `ActionsSection` right after the
   facts, with its heading as `focusOnClose`.
8. **Page and nav.** Add the page under `src/app/(ops)/ops`, and its
   link to `src/components/ops/ops-nav.ts`, behind the screen's read
   permission.

## Home

`/ops` is where a shift starts. On top are the figures of today, with the
last four weeks as bars. Below them is "Needs attention", the list of what a
person has to look at. On a phone the list comes before the bars. The two
parts load by themselves, so the list does not wait for the sums, and each
says so when it did not load.

Nothing on it is about the person who looks. Every count and every figure
leaves out what is theirs, as their lists do, with its age and its mark. So
no number on the home tells somebody on staff who is a customer too how many
of their own records wait or how much of their own money is held, and none
can be worked out from two of them. The journals the two databases of the
ledger differ on are counted whole, as the ledger's health is. What a few
other screens give away is in
[the threat model](security.md#information-disclosure).

### The figures of today

`GET /api/ops/v1/overview/money` (`getOpsMoney`, `src/server/ops/money.ts`)
needs `ops:console:access`. Each figure needs the read permission of its area
as well, and is left out of the answer without it:

| Figure                    | What counts in it                                                                    | Needs                | Leads to         |
| ------------------------- | ------------------------------------------------------------------------------------ | -------------------- | ---------------- |
| Money in today            | Deposits that settled today                                                          | `ops:transfers:read` | Every deposit    |
| Money out today           | Withdrawals that settled today, to a bank or on chain                                | `ops:transfers:read` | Every withdrawal |
| Held for a person         | What the open screening holds stop                                                   | `ops:holds:read`     | The open holds   |
| Differences with the bank | What the open breaks come to, each by its size, so two that differ do not cancel out | `ops:recon:read`     | The open breaks  |

- Each stands next to the same time yesterday: what had come in and gone out
  by then, what was held then, and what did not agree then.
- A transfer counts on the day it settled. When it came back after that, it
  counts the other way on the day it did. So a day that is over never
  changes. One that has not settled counts nowhere.
- A day is a day in UTC, as the bank's are, wherever the reader is
  (`moneyWindow` in `src/domain/ops/money-days.ts`).
- Everything is in dollars. One ACUSD counts as one, and the sum is rounded
  to the cent (`inCents`).
- The bars are the last 28 days. The last one is today and has what the
  figures have.
- The change has no colour. More money in is not good news by itself.
- The screen asks again every minute.

### Needs attention

One line for each queue that is not empty and for each open alert: what it
is, why it is there, how many wait, how long the oldest has, and a link to
the list that has them. A queue with nothing in it has no line.

The most urgent come first, and then the one that has waited longest
(`src/domain/ops/attention.ts`). One that does not say since when comes
before those that do.

| Mark   | On                                                                                                                                                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Now    | An alert that is told as "Now", and differences between the two databases of the ledger                                                                                                                                                                                                    |
| Urgent | Any other alert, dead events, bank statements that do not come in, whatever is stuck and not only parked, and a queue whose oldest has waited too long: an hour for a parked transfer, a day for a hold, a Travel Rule review, a request for a second person or a difference with the bank |
| None   | What is within its time. Identity and business reviews never get a mark: no money waits in them, and no alert is told about them                                                                                                                                                           |

A queue is urgent exactly when [an alert](alerts.md) about it would be told,
by the same times (`urgencyOfQueue`, `src/domain/alerts/timings.ts`), as far
as the person may see it.

`GET /api/ops/v1/overview` (`getOpsOverview`) needs `ops:console:access`.
Each count needs its area's read permission as well, and is left out of the
answer without it. Each is counted by what its own list goes by, so the home
never disagrees with the list it links to, or with the `stuck` a run of
background work reports for the records the person may see. All are read in
one snapshot (`readSnapshot`), so they agree with each other:

| Line                           | Counted by                                                                                           | Needs                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- | ---------------------- |
| The title of an alert          | The open rows of `alerts` that are not about another line (`isCountedOnHome`), the same for everyone | `ops:alerts:read`      |
| Differences in the ledger      | `countStuckDifferences`, its sweeper's count. Only with the ledger in TigerBeetle                    | `ops:ledger:read`      |
| Parked transfers               | Transfers in `parked`, as the list shows them                                                        | `ops:transfers:read`   |
| Stuck transfers                | In place of the line above, once others are stuck too (`stuckTransfer`)                              | `ops:transfers:read`   |
| Stuck orders                   | `stuckOrders`, what the order sweeper counts by, as the Stuck view shows them                        | `ops:orders:read`      |
| Stuck conversions              | `stuckConversions`, what the conversion sweeper counts by, as the Stuck view shows them              | `ops:orders:read`      |
| Dead events                    | Outbox events with the status `dead`, as the outbox list shows them                                  | `ops:outbox:read`      |
| Bank statements do not come in | `importStatus`, as the import judges it. The alert about it takes its place                          | `ops:recon:read`       |
| Differences with the bank      | `countOpenBreaks`, as the breaks list shows them                                                     | `ops:recon:read`       |
| Holds                          | `countOpenHolds`, as the holds list shows them                                                       | `ops:holds:read`       |
| Travel Rule reviews            | `countTravelRuleReviews`, as the queue lists them                                                    | `ops:travel-rule:read` |
| Approvals                      | `countPendingApprovals`, as the list shows them                                                      | `ops:approvals:read`   |
| Identity reviews               | `countReviewQueue`, as the queue lists them                                                          | `ops:kyc:read`         |
| Business reviews               | `countBusinessReviews`, as the queue lists them                                                      | `ops:kyb:read`         |

- The oldest parked transfer is the one parked first (`parked_at`), the
  order of the Parked view.
- Stuck transfers are the parked ones with those behind a dead event or
  with an answer that cannot be read. Nothing says since when the others are
  stuck, so the line has no age, and it is urgent. For someone with no
  customer record it has as many as the sweeper's `stuck`.
- The answer has the emergency stop for everyone who opens the console,
  since it changes what every area does. While it is on, the banner of every
  page says so to a role that reads the outbox, and a sentence above the
  list to one that does not.
- The screen asks again every 30 seconds.

## Identity reviews

An application the provider could not decide waits for a reviewer. The
flow is in [flows/onboarding.md](flows/onboarding.md).

**The list**, `/ops/kyc`, is the queue by default: the applications in
review, the longest waiting first. The filter bar shows one other
state, or All, the newest application first, and finds one application
by its exact id within the state chosen. The cursor pager moves through
the pages. The API sends 100 a page when it is not asked for fewer, as
it did before it had pages, and the screen asks for 25.

**One application**, `/ops/kyc/[applicationId]`, shows:

- who applied, as they signed in;
- the answers they gave, each in words;
- what the provider found, in words: why it came to a reviewer, and
  the provider's own words when they were not a code the product knows.
  Never the provider's raw answer, which the API does not carry;
- every move, with why and who made it;
- the audit trail;
- Approve and Reject, through `OpsActions`. Approve asks to confirm,
  since it verifies the customer at once. Reject asks for a reason from
  `DECLINE_REASONS`, and each option says whether the person may apply
  again.

**The gate** is `kycActionGate` in `src/domain/onboarding/ops-gate.ts`:

| Code                            | When                                         | The API answers |
| ------------------------------- | -------------------------------------------- | --------------- |
| `KYC_APPLICATION_NOT_IN_REVIEW` | The application does not wait for one        | 409             |
| `KYC_DECIDE_NOT_PERMITTED`      | The role cannot decide applications          | 403 `FORBIDDEN` |
| `KYC_OWN_APPLICATION`           | The application is the person's own          | 404 `NOT_FOUND` |
| `DEMO_OTHER_TOUR`               | In demo mode, another visitor's tour made it | 403             |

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

## Business reviews

Every business application waits here once its checks have reported,
clear or not. The flow is in
[flows/business-onboarding.md](flows/business-onboarding.md).

**The list**, `/ops/kyb`, works as the list of identity reviews does,
25 a page.

**One application**, `/ops/kyb/[applicationId]`, shows first what to
look at: whose check failed, whose asks for a closer look, and the flags
(`REVIEW_FLAGS`). Then what changed since it was last sent, the company,
the people with their shares, roles and findings, the decision, every
move and the audit trail.

**The gate** is `kybActionGate` in `src/domain/business/ops-gate.ts`:

| Code                            | When                                         | The API answers |
| ------------------------------- | -------------------------------------------- | --------------- |
| `KYB_APPLICATION_NOT_IN_REVIEW` | The application does not wait for one        | 409             |
| `KYB_DECIDE_NOT_PERMITTED`      | The role cannot decide applications          | 403 `FORBIDDEN` |
| `KYB_OWN_APPLICATION`           | The person is the applicant                  | 404 `NOT_FOUND` |
| `KYB_CHECK_FAILED`              | For an approval: a check failed              | 409             |
| `DEMO_OTHER_TOUR`               | In demo mode, another visitor's tour made it | 403             |

An approval of something referred or flagged gives a reason, or is
refused with 422 `KYB_APPROVAL_REASON_REQUIRED`. The order of the checks
is the one identity reviews have, and a decision asks for no fresh code
for the same reasons: it moves no money.

A decision answers with the id, the state and the version only, since
the idempotency record keeps the answer. The screen loads the
application again.

The pages of a hold and of a transfer name the business next to the
person who signs in for it.

## Holds

The flow is in [flows/screening-holds.md](flows/screening-holds.md),
with the gate and who may do what.

- `/ops/holds` lists the holds with `DataTable`, the filter bar and the
  cursor pager. The filters are the state (open, the default, decided,
  released or rejected) and the reason. Open holds come oldest first,
  decided ones newest decision first. `GET /api/ops/v1/holds` takes
  `reason` next to `state`, and its cursor names both.
- `/ops/holds/[holdId]` shows the hold, its moves and its audit
  trail, and decides it through `OpsActions`. Release and Reject each
  open a dialog with the amount, the customer and where the money goes,
  and ask for a reason from a list of their own. The code for a release
  is asked for after that, for this hold and this reason. The page then
  shows who decided and why. The release and reject answers carry the
  trail too.

## Travel Rule reviews

A send of ACUSD whose Travel Rule record no rule could settle waits here.
The flow, with the reasons and what is kept, is in
[flows/travel-rule.md](flows/travel-rule.md).

- `/ops/travel-rule` lists the records in review, the longest wait
  first. The filter shows any other state, or All, newest first. The
  customer is shown by name to a role that decides, and by id to others.
- `/ops/travel-rule/[transferId]` shows what the customer said, what the
  vendor said of the address, the message and its answer, the moves and
  the decision. The names are there for a role that decides, and gone
  once the retention period is over. A decision answers without them, and
  the page loads the record again.

**The gate** is `travelRuleActionGate` in
`src/domain/travel-rule/ops-gate.ts`:

| Code                               | When                                         | The API answers |
| ---------------------------------- | -------------------------------------------- | --------------- |
| `TRAVEL_RULE_NOT_IN_REVIEW`        | The record does not wait for a person        | 409             |
| `TRAVEL_RULE_CANNOT_APPROVE`       | For Approve: no note would be true of it     | 409             |
| `TRAVEL_RULE_NOTHING_TO_ASK`       | For Ask again: the answer could not change   | 409             |
| `TRAVEL_RULE_DECIDE_NOT_PERMITTED` | The role cannot decide records               | 403 `FORBIDDEN` |
| `TRAVEL_RULE_OWN_CUSTOMER`         | The send is the person's own                 | 404 `NOT_FOUND` |
| `DEMO_OTHER_TOUR`                  | In demo mode, another visitor's tour made it | 403             |

No note fits a record whose customer has no name, or whose address the
vendor has said nothing of yet, as when the customer could not be paid.
Such a record is asked again or rejected, and the page says which. A send
of before a freeze waits here too, also once the account goes on. Asking
again lets its details go, and its payout then stops for a decision of its
own ([freezing an account](flows/account-freeze.md#letting-the-account-go-on)).

An approval takes a note that fits the record (`approveNotesFor`), or is
422, and a fresh code for `ops:travel-rule:approve`. A decision locks the
send first and then its record, the order background work takes them in.

## Approvals

The flow is in [flows/second-approval.md](flows/second-approval.md), with
what needs two people and why.

- `/ops/approvals` lists the requests that wait, the oldest first, or the
  ones that ended.
- `/ops/approvals/[approvalId]` shows who asked, for what and why, the
  amount, a link to the record and what approving does. Approve says it
  once more in its confirm. The person who asked sees Withdraw in place
  of Decline.
- On the page of a hold, a parked transfer and a Travel Rule record the
  button says "Ask to release" when a second person is needed. While a
  request waits, that button is closed and a line links to the request.
  The answer to asking says that nothing has changed yet.

## Transfers

`/ops/transfers` lists every deposit and withdrawal. It opens on the
**Parked** view: transfers that background work could not finish, by
when each was last parked (`parked_at`), the one that has waited
longest first. A late return parked today waits behind a payout parked
yesterday, however old the deposit is. **Stuck** has every transfer that
does not go on without a person (`stuckTransfer`): the parked ones, those
behind a dead event, and those with an answer that cannot be read.
**All** lists every state, newest first, and filters by kind and state.
Choosing the parked state there gives the queue's order. Each view finds
one transfer by its id or by its provider's reference. The name of a
customer in the list, and the link "Every transfer of this customer" on a
detail, narrow it to that customer. The view, the filters and the page are
in the query string.

`/ops/transfers/{id}` shows:

- the facts: kind, state, amount, the bank account or address (masked),
  the provider's reference and the key the platform asks it under, the
  status checks and the next one,
- why it was parked, from which state and since when, with the facts
  the park recorded: the tries of the hand-over, the status checks, the
  reason the bank gave for a late return, whether the provider may have
  taken a payout, why a customer could not be paid,
- the customer, the screening hold that stopped it, if any, and where
  the Travel Rule record of a send stands,
- the timeline in the product's own states, with who moved it and why,
- the postings: every journal under the transfer's id, debits and
  credits side by side,
- the outbox events, with the last error in words,
- the audit trail,
- the ways out of `parked`, below.

### Resolving a parked transfer

A parked transfer has a few ways out, set by the state it was parked
from (`parkedExits` in `src/domain/transfers/states.ts`). Each is a
button on the detail page, with one line on what it does:

| Button          | Goes to                      | The money                                             |
| --------------- | ---------------------------- | ----------------------------------------------------- |
| Carry on        | The state it was parked at   | Stays where it is. Background work goes on            |
| Keep it settled | `settled`, for a late return | Stays with the customer, though the bank took it back |
| Mark settled    | `settled`                    | The settlement is posted                              |
| Mark failed     | `failed`                     | What was posted is undone. A lock is given back       |
| Mark returned   | `returned` (deposits only)   | What was posted is undone                             |

Each asks why, from a fixed list (`TRANSFER_RESOLVE_NOTES`), and a fresh
code: `ops:transfer:resolve` lasts 300 seconds and covers one request. The
note is the reason of the move and of the audit row.

The gate (`transferActionGate` in `src/domain/transfers/ops-gate.ts`)
answers for every state a parked transfer could go to, in this order:

| Code                             | Status | When                                                   |
| -------------------------------- | ------ | ------------------------------------------------------ |
| `TRANSFER_NOT_PARKED`            | 409    | The transfer is not parked                             |
| `TRANSFER_EXIT_NOT_ALLOWED`      | 409    | The machine does not allow that way out from its state |
| `TRANSFER_NOT_HANDED_OVER`       | 409    | Settling a payout the provider never received          |
| `TRANSFER_RESOLVE_NOT_PERMITTED` | 403    | The role cannot resolve transfers (`FORBIDDEN`)        |
| `DEMO_OTHER_TOUR`                | 403    | In demo mode, another visitor's tour made it           |

A payout parked on its way to the provider (`submitting`) never reached
it when the park says the provider cannot have it, or when it was
parked because the customer could not be paid before any try to hand
it over (`neverHandedOver`). Settling it would post a payout that never
went out, so only Carry on and Mark failed are open.

The gate also refuses a transfer of the caller's own customer account
(`TRANSFER_OWN_CUSTOMER`), just before the demo's rule. The route never
gets that far with one: it answers 404 first, as for a transfer that
does not exist.

`POST /api/ops/v1/transfers/{id}/resolve` locks the row, checks
`expectedVersion`, asks the gate with the caller's roles read again, and
moves the transfer with `unparkTransfer`, which writes the transition,
the journals, the audit row at high severity and, for a way back to a
hand-over, the event that runs it again. A note that does not fit the
way out is 422. When the park says the provider may have taken a
payout, failing it takes the note "Confirmed with the provider", the
only one the page offers then: any other is 409
`TRANSFER_PROVIDER_NOT_CONFIRMED` (`resolveNotesFor`). A payout parked
after the provider took it (`submitted`) has reached it, whatever its
park says, for any reason it was parked. One parked on its way there
(`submitting`) because its tries ran out may have: the retry lane
records it, and a park written before it did is read that way. A payout
resumed and parked again keeps what an earlier park said. The page, the
gate and the request all read it through `providerMayHaveOf`. A journal the
ledger refuses, such as the return of a deposit the customer has spent,
is 409 `INSUFFICIENT_FUNDS`, and nothing is written.

With the ledger in TigerBeetle there is one more refusal, here and for the
decisions on a Travel Rule record, an approval and a cancel at the broker:
409 `LEDGER_AHEAD`. An earlier decision went through in the ledger, and was
lost before the record was saved. The message says what happened to the
money, that this decision moved none and saved nothing here, and which
button makes the earlier one again, such as "Mark failed". That settles it,
and nothing moves twice ([why](ledger-tigerbeetle.md#turns)). "Mark failed"
itself goes through when a settlement was lost: it undoes that too.

One person resolves a transfer, with a fresh code. From the amount of
`SECOND_APPROVAL_FROM` on, an end takes a second person
([flows/second-approval.md](flows/second-approval.md)). Carrying on
does too for a late return, for a customer who could not be paid, and for a
payout whose account was frozen since the customer asked, whatever it was
parked for. It does for no other.

Before a withdrawal goes back to `submitting`, the page says whether the
customer can be paid right now, by the same check the payout makes. If
not, carrying on parks it again with `CUSTOMER_NOT_PAYABLE`, and nothing
goes to the provider. The line under "Carry on" says when the account was
frozen since the customer asked, so that this lets a payout go which the
freeze would stop. When the park says the provider may have taken the
payout, the page says to ask the provider first. Each warning is said
again in the confirm of the way out it is about. The runbook has the
steps: [A parked transfer](runbooks/stuck-background-work.md#a-parked-transfer).

## Customers

`/ops/customers` finds a customer by a whole email address, the start of a
name or an id (`src/domain/customers/search.ts`). Without a search it lists
everybody, the newest first, and the filter leaves the frozen accounts alone.
Every staff role reads it. Nobody finds their own account in it.

What is typed there is a name or an email address, so it goes out in the body
of a request and is never part of a URL, which servers, proxies and browsers
keep. The tab remembers it for a few minutes, so that Back from a customer
returns to what was found.

`/ops/customers/[customerId]` is the page somebody has open while the customer
is on the phone. It reads in the order of every detail page:

- **On top** who it is, whether the account is active, frozen or closed, and
  what they may do now, by the rules their own app asks. For a frozen account
  it is who froze it, when and why.
- **Account** has the one action that fits. A freeze takes one person, and its
  dialog says how much of what is under way stops, and what is too late to
  stop. Letting the account go on takes two: the button only asks.
- **Money** has the total as large as on the customer's own page, and of each
  asset what is free, set aside or on its way. When the ledger does not
  answer, the card says so, and the button still works.
- **Under way** is all that has not ended, each with what a freeze does to it,
  and once the account is frozen, with what it did. A payment that screening
  holds is among it.
- **Limits** is how much they may move, and how far that is used
  ([below](#the-limits-of-a-customer)).
- **Beside it** is how they sign in, whether their checks passed, and the
  addresses they can send to, the newest first, each with the day it was
  added. One that was added last night is what a stranger leaves behind.
- **The past** is what has ended, the story of the status once there is one,
  and the audit trail. Who opened the page is in the audit log and not in the
  trail.

What a freeze does, and why nothing leaves after it, is in
[Freezing an account](flows/account-freeze.md). What to do in which order when
an account was taken over is in the
[runbook](runbooks/account-takeover.md). The screens are in
`src/components/ops/customers`.

## The limits of a customer

How much a customer may move goes by their level
([what may leave](limits.md)). `GET /api/ops/v1/customers/{customerId}/limits`
shows staff what the customer sees: the level, how far each limit is used,
and the deposits and sales that cannot leave yet. It also says who changed the level
last and why.

An admin puts a customer on another level with a reason from a list and a
fresh code, which is good for that customer and that level alone. The change
counts from the next deposit or withdrawal on. Raised takes a second person
while `SECOND_APPROVAL_FROM` is set, and waits under
[Approvals](#approvals) until then. The card for it is
`src/components/ops/customers/LevelCard.tsx`.

Lowering a level stops nothing that was asked for already. It counts
against the lower limit, so nothing more leaves until there is room again.

## Reconciliation

`/ops/reconciliation` compares the ledger with the statements of the
bank, read with `ops:recon:read`. It has two tabs:

- **Days**, the default, newest first: the bank's closing balance, the
  ledger at the same moment and the difference. Above them, how far the
  statements have come, and a warning when the import has stopped or no
  statement has come for 36 hours.
- **Breaks**, the open ones first, the longest wait on top.

A day opens its proof, its breaks, what still waits for its other side,
and the lines of the statement. Days and times are in UTC, as the bank's
days are. A break opens with what it is and what to do next, then both
sides, with links to the transfer or the order, the journal and the
statement.

An admin ends an open break with one of the reasons that fit it
(`RESOLVE_REASONS`), behind a fresh code for `ops:recon:resolve`. The
code lasts 600 seconds and covers many, since breaks come in groups and
no reason moves money or posts a journal. The request waits for the
import to let go, checks `expectedVersion`, and asks the gate
(`breakActionGate` in `src/domain/reconciliation/gate.ts`):

| Code                          | Status          | When                                                                |
| ----------------------------- | --------------- | ------------------------------------------------------------------- |
| `RECON_BREAK_NOT_OPEN`        | 409             | It has cleared, or somebody ended it                                |
| `RECON_REASON_NOT_ALLOWED`    | 409             | The reason does not fit this type of break                          |
| `RECON_RESOLVE_NOT_PERMITTED` | 403 `FORBIDDEN` | The role cannot end breaks                                          |
| `RECON_OWN_CUSTOMER`          | 404 first       | The break is about the person's own account                         |
| `RECON_NO_OFFSET_LINE`        | 409             | No unused line cancels it, or the one named is not offered any more |
| `DEMO_OTHER_TOUR`             | 403             | In demo mode, another visitor's tour made its transfer or order     |

What each type of break means, and how the comparison works, is in
[reconciliation.md](reconciliation.md).

## Orders

`/ops/orders` lists the share orders of every customer, read with
`ops:orders:read`. It has two views:

- **Stuck**, the default, oldest first: the orders the sweeper leaves
  for a person, by the very condition it counts them with
  (`stuckOrders` in `src/server/orders/sweeper.ts`). That is an order
  the broker holds two days after it was placed
  (`ORDER_POLLING_MAX_AGE_MS`), shown as "Past its time", and an order
  past its end that a dead event holds back, shown as "Behind a dead
  event".
- **All**, newest first.

The filters, the view and the page are in the URL: state, side, share,
and an exact order id or customer id. Each row opens the order, with
its customer, fills and moves in words for ops. The journals of the
order and of each fill go only to a role that reads the ledger, as
on every detail page.

**Cancel at the broker** is for an order the broker holds that the
sweeper has stopped asking about: two days after it was placed, or at
any age once a dead event holds it back, since the sweeper leaves such
an order alone and the cancel needs no event. A dead event that is
requeued later finds the order ended and does nothing. It needs
`ops:orders:resolve`, a fresh code for `ops:order:resolve`, good for this
order alone, and a note from a fixed list (`ORDER_CANCEL_NOTES`). The
request asks the broker to cancel under `order-cancel:<orderId>` and takes in its answer, with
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
| `ORDER_OWN_CUSTOMER`          | 404 first       | The order is about the person's own account        |
| `DEMO_OTHER_TOUR`             | 403             | In demo mode, another visitor's tour made it       |

An answer to the cancel that is not final can be what the broker said
to an earlier cancel under the same key, so the request then asks the
broker where the order stands, with `getOrder`, and takes that in instead.
An order the broker still holds stays open, and its page says to look
again later.

A call to the broker can fail: `ORDER_BROKER_UNAVAILABLE` (503) when it
did not answer, its deadline included, and sending again is safe, and
`ORDER_BROKER_REFUSED` (502) when it refused for good. Nothing is
changed here in either case. When the broker took the cancel and only
reading the order back failed, the code is the same, and the answer says
the cancel was sent. For a failure worth another try it says that
sending again sends the same cancel under the same key and reads its
answer. For one for good it does not ask to send again, and says nothing
reads the order again on its own, since the sweeper leaves an order past
its age alone and a dead event holds its polls back: requeue its dead
event if it has one, or ask an engineer. The log has the broker's
answer. A failure to take the answer in is not the broker's, and answers
as any failure of the app does. So does `LEDGER_AHEAD`, with the ledger in
TigerBeetle: an earlier answer of the broker reached the ledger and was lost
before the order was saved, and this one leaves something of it out. Then
the broker has the cancel, and nothing is saved here. The audit row of
the action is
`orders.order.broker_cancel_sent`, at high severity, with the note. The
move and its own audit row are the ones any answer of the broker makes.
The customer sees the order cancelled, with no reason and no word of who
asked.

## Conversions

`/ops/conversions` lists the conversions of every customer, read with
`ops:orders:read` as well. Its stuck view has the conversions the
sweeper leaves for a person (`stuckConversions` in
`src/server/conversions/sweeper.ts`): submitted and polled for a day
from `polling_since` (`CONVERSION_POLLING_MAX_AGE_MS`), or held back by
a dead event. The filters are state, direction, and an exact
conversion id or customer id.

**Ask the issuer again** is for a submitted conversion past its day of polling,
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
| `CONVERSION_OWN_CUSTOMER`          | 404 first       | The conversion is about the person's own account        |
| `DEMO_OTHER_TOUR`                  | 403             | In demo mode, another visitor's tour made it            |

The outbox handles the events of a conversion one at a time, so a
poll queued behind a dead event would never run, and one queued behind
an event still being tried would run right after it. The gate reads
the conversion's events under its lock, with the sweeper's own
condition (`noUnfinishedEvent`). A conversion held back by a dead
event is shown as "Behind a dead event", also once it is past its
day of polling.

Its audit row is `conversions.conversion.polling_restarted`, at high
severity, with the note.

## Alerts

`/ops/alerts` says what is wrong with the platform as a whole, what is
watched and how each part stands, and what was wrong before. It reads with
`ops:alerts:read`. What is behind it is in [docs/alerts.md](alerts.md).

- **Open alerts.** A card for each, the urgent ones first: what is
  wrong, what to do, a link to the screen to do it on, and the messages, word
  for word. Of the reminders it shows the last, and how many there were.
  **I'm on it** (`ops:alerts:take`) tells the others who has it. Somebody else
  can take it over. It hides nothing and ends nothing, so it asks for no fresh
  code. It is written to the audit log.
- **What is watched.** A line for each check with how it stands now. Nothing
  the app finds wrong is called fine, also before the next look opens an alert
  about it. Above the lines it says when the app last looked, where messages
  go, whether they get out, and who notices when the app itself falls silent.
- **Past alerts.** The newest first, with who was on each and how long it
  was open.

`GET /api/ops/v1/alerts/watch` starts a run of background work when a look is
due, so the page keeps the watch going on a day on which nothing else does.

## Outbox

`/ops/outbox` is how background work stands: a summary, the switches,
the events and one event's page. It reads with `ops:outbox:read`, and
a requeue and the switches need `ops:outbox:manage`. What it reads is
in `src/server/outbox/ops-*.ts`.

`GET /api/ops/v1/outbox/summary` counts the events by status and by
type, says how long the oldest pending event has waited, and lists the
switches. The events come dead first, then oldest first, in the order
they were appended, with filters for status (every event that is not
done by default), type and record. An event's page has its record,
with a link to the record's page when it has one, its attempts, its
last error in words (`lastErrorInWords`, as on a transfer: the cause
first, never a stack or a query's parameters, and a failed provider
call as a sentence with its code), the ids of its payload and nothing
else of it, and its audit trail.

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
something and do nothing. The note comes from the list for turning a
switch on, or the one for turning it off (`OUTBOX_SWITCH_NOTES_FOR`),
and one from the other list is 422. Turning the emergency stop on asks
for a confirm that says what stops.

While the emergency stop is on, every page of the console shows a
banner at the top. The layout reads the switch for the first paint,
and the banner's query keeps it current.

The gate of both actions is `src/domain/outbox/ops-gate.ts`: the event
is dead, its type has a handler in this version (a drain never claims
an event without one, so a requeue would leave it pending for ever:
409 `OUTBOX_EVENT_NOT_HANDLED`), the key is known, and the person holds
`ops:outbox:manage`. In demo mode, when the event's record has a
journey, a requeue also needs the caller's browser to hold it, or it is
403 `DEMO_OTHER_TOUR` ([Each tour belongs to its browser](demo.md#each-tour-belongs-to-its-browser)).
An event of a record with no journey, such as one of the demo world's,
is open to every visitor.
The notes are fixed lists there too.

## Ledger

`/ops/ledger` says whether the ledger balances, lists the journals and
shows one journal. It reads with `ops:ledger:read` and changes
nothing (`src/server/ledger/ops-ledger.ts`).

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

With the ledger in TigerBeetle
([how it is compared](ledger-tigerbeetle.md#what-the-sweeper-does-and-what-it-never-does))
the balances are its own, and the answer has `tigerBeetle` as well: when
background work last compared it with the journals in Postgres, and the
journals the two do not agree on (`src/server/ledger/differences.ts`).
They are grouped by what happened, each with what to do, at most 100
journals in all. One that is open for ten minutes needs a person, and
counts on the home. [The runbook](runbooks/tigerbeetle.md) has the rest.

## Audit log

`/ops/audit` is the audit log, a row's page and the plain fields it
changed. It reads with `ops:audit:read` and changes nothing
(`src/server/audit/ops-*.ts`).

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

## Users

`/ops/users` lists everyone who can sign in and the roles each one
holds, for `ops:users:read`. An admin changes a person's roles there,
with `ops:roles:assign` and a fresh code for `ops:role:assign`, and
each change is written to the audit log. While `SECOND_APPROVAL_FROM` is
set, giving a role that can act is sent for approval instead, and the
roles stay as they are until someone else approves. Taking the customer role away
ends the person's access to their account, not their money.

## Integrations

`/ops/integrations` is where staff manage the other systems of the
business: the API keys of the partner API and the webhook endpoints.
What a key opens, what a webhook carries and how to check one are in
[integrations.md](integrations.md). Admins manage, auditors read, and
reviewers do not see the area: it is not in their nav, its page tells
them they have no access, and its routes answer 403.

- The page lists the keys and the endpoints, newest first, each with a
  form to make a new one for an admin. Each list shows its newest 25
  and has no pager, since the page holds two lists and a list keeps its
  page in the URL's one `cursor`. Past 25 the list says so, and an
  older key or endpoint is opened from its rows on `/ops/audit`. Making either asks for a fresh
  code. Its secret is shown once, under the form, from the answer that
  made it, with a button to copy it. It is held in the page's state
  only, and kept in no query, URL or storage. A rotation's write drops
  its answer from React Query's mutation cache as soon as it is shown,
  instead of keeping it there for minutes. Leaving the page loses it,
  and an answer replayed for the same `Idempotency-Key` holds null in
  its place.
- `/ops/integrations/keys/{keyId}` shows a key: its prefix, scopes,
  state, who made it, when it was last used and when it expires. An
  admin rotates it, with the overlap from a fixed list (none, one hour,
  24 hours) and a fresh code, or revokes it, which needs no code and
  cannot be undone.
- `/ops/integrations/webhooks/{endpointId}` shows an endpoint: its URL,
  event types, status and the end of a secret's overlap. The URL is
  whole for an admin. An auditor sees `/…` in place of its path and
  query, which can hold a token, here, in the list and on a delivery. An admin
  pauses and resumes it, or gives it a new secret with an overlap and a
  fresh code. Below, its deliveries, newest first, filtered by state in
  the URL: waiting, delivered or failed.
- `/ops/integrations/deliveries/{deliveryId}` shows a delivery: the
  event it tells, every try with its outcome, status code and time
  taken, and the audit trail. **Send again** starts a new round of
  tries with the same `webhook-id`. It asks for no fresh code, and can
  be pressed again once each round ends, on a delivered webhook too, so
  a receiver has to skip an id it has seen. In demo mode it also shows what the
  demo's sink received ([demo mode](demo.md#webhooks-go-to-a-sink-inside-the-app)).

The gates (`src/domain/integrations/gate.ts`) give the reason for each
disabled action: a key that is revoked or expired, an endpoint that is
paused or active already, a delivery that is waiting already, or one
whose endpoint is paused. At most ten endpoints are active at once.
While ten are, Resume is disabled and says so, and the server refuses
a resume or a new endpoint with `WEBHOOK_ENDPOINT_LIMIT`. Every write
locks its row, compares the version the person looked at, and writes
an audit row with the key's prefix or the endpoint's host, never a
secret or a whole URL: a URL's path or query can hold a token.

A delivery about a person's own transfer is one of their own records,
so a member of staff who is also a customer does not see it.
