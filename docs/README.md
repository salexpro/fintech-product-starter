# The docs

[The patterns](patterns.md) is the place to start: every pattern in one
table, with why it matters, its code and its page.
[Making it yours](using-it.md) is for when you build on it.

## Guides

- [The API](api.md): what a request goes through, the errors, and
  how to add a route.
- [Step-up](step-up.md): from the click to the write.
- [The ledger](ledger.md): accounts, buckets, each flow's journals
  and what the database enforces.
- [The ledger in TigerBeetle](ledger-tigerbeetle.md): one money move
  through two databases, and every point where it can be cut off.
- [What may leave](limits.md): limits over time, deposits the bank can
  still take back, and sales the broker has not paid for.
- [Reconciliation](reconciliation.md): the ledger against the
  bank's statements, the breaks and the proof of a day.
- [Alerts](alerts.md): what is watched, how silence is found, who is
  told and how to set it up.
- [Providers](providers/README.md): ports, mocks and real adapters,
  with a page per kind.
- Flows: [onboarding](flows/onboarding.md),
  [business onboarding](flows/business-onboarding.md),
  [deposit](flows/deposit.md),
  [withdrawal](flows/withdrawal.md),
  [screening holds](flows/screening-holds.md),
  [the Travel Rule](flows/travel-rule.md),
  [a second person's approval](flows/second-approval.md),
  [freezing an account](flows/account-freeze.md),
  [orders](flows/orders.md) and
  [conversion](flows/conversion.md).
- [Integrations](integrations.md): API keys, the partner API,
  webhooks, how to check a signature, and rotation.
- [The ops console](ops.md): who can do what, gates and actions, and
  how to add a screen.
- [Demo mode](demo.md) and [deploying the demo](deploy.md).
- Runbooks: [an alert came](runbooks/alerts.md),
  [an account was taken over](runbooks/account-takeover.md),
  [a customer lost phone and codes](runbooks/lost-second-factor.md),
  [background work is stuck](runbooks/stuck-background-work.md),
  [restoring a backup](runbooks/restoring-a-backup.md),
  [reconciliation](runbooks/reconciliation.md),
  [TigerBeetle](runbooks/tigerbeetle.md),
  [the nightly reset](runbooks/demo-reset.md) and
  [rotating a secret](runbooks/secret-rotation.md).
- Auth: [Better Auth](auth/better-auth.md), the default,
  [getting back into an account](auth/recovery.md), and the
  stubs for [Auth0](auth/auth0.md) and [Clerk](auth/clerk.md).
- [The threat model](security.md), [reporting a problem](../SECURITY.md)
  and [contributing](../CONTRIBUTING.md).
- [The UI kit](../packages/ui/README.md).

## Decision records

Each says what was decided, what was turned down and what it costs.

- [0001: one app with a pure domain](adr/0001-one-app-with-a-pure-domain.md)
- [0002: Postgres through Drizzle](adr/0002-drizzle-and-postgres.md)
- [0003: money as bigint](adr/0003-money-as-bigint.md)
- [0004: ledger buckets](adr/0004-ledger-buckets.md)
- [0005: idempotency in four layers](adr/0005-four-layer-idempotency.md)
- [0006: the outbox](adr/0006-postgres-outbox.md)
- [0007: background work on serverless](adr/0007-background-work-on-serverless.md)
- [0008: auth behind an adapter](adr/0008-auth-behind-an-adapter.md)
- [0009: step-up grants on the server](adr/0009-step-up-grants-on-the-server.md)
- [0010: OpenAPI from zod contracts](adr/0010-openapi-from-zod-contracts.md)
- [0011: mock providers by default](adr/0011-mock-providers-by-default.md)
- [0012: no optimistic UI for money](adr/0012-no-optimistic-ui-for-money.md)
- [0013: the ledger store](adr/0013-ledger-store.md)
- [0014: API keys](adr/0014-api-keys.md)
- [0015: outbound webhooks](adr/0015-outbound-webhooks.md)
- [0016: passkeys](adr/0016-passkeys.md)
- [0017: a business is a customer](adr/0017-a-business-is-a-customer.md)
- [0018: bank reconciliation](adr/0018-bank-reconciliation.md)
- [0019: the Travel Rule before the payout](adr/0019-the-travel-rule-before-the-payout.md)
- [0020: a second person's approval](adr/0020-a-second-persons-approval.md)
- [0021: a register next to TigerBeetle](adr/0021-a-register-next-to-tigerbeetle.md)
- [0022: alerts go past what they watch](adr/0022-alerts-go-past-what-they-watch.md)
- [0023: a code approves one payment](adr/0023-a-code-approves-one-payment.md)
- [0024: totals of the past are worked out](adr/0024-totals-are-worked-out.md)
- [0025: what may leave is worked out when it is asked for](adr/0025-what-may-leave.md)
- [0026: one person freezes an account, two let it go on](adr/0026-one-person-freezes-two-let-it-go-on.md)
- [0027: recovery opens the door, not the safe](adr/0027-recovery-opens-the-door-not-the-safe.md)
- [0028: a page brings its data](adr/0028-a-page-brings-its-data.md)
