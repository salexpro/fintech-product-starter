# Threat model

What can go wrong in this app, what stops it, and what does not. Report a
problem through [SECURITY.md](../SECURITY.md).

Read [the known gaps](#known-gaps) first if you plan to put real money through
it. No outside team has tested this code.

## Where trust changes

| Boundary                          | The other side                       | What the app relies on                                    |
| --------------------------------- | ------------------------------------ | --------------------------------------------------------- |
| Browser to app                    | Customers, staff, anyone             | A session cookie, and a fresh code for sensitive actions  |
| Scheduler to cron route           | Whatever calls `/api/cron/tick`      | `CRON_SECRET` as a bearer token                           |
| Business systems to partner API   | Your own back office                 | A scoped API key, on read-only routes                     |
| App to webhook endpoint           | A URL an admin typed                 | A signature, and a guard on where the call may go         |
| App to Postgres                   | One database role                    | Constraints and triggers that hold for hand-typed SQL too |
| App to TigerBeetle, if you use it | Anyone who reaches the port          | The network. TigerBeetle has no sign-in                   |
| App to providers                  | Vendors, mocked by default           | Ports, deadlines, idempotency keys                        |
| Staff to customers                | An employee who is a customer too    | A gate per action, own records hidden                     |
| Repository to supply chain        | Packages, GitHub Actions, committers | Pinned versions, a wait before install, scans             |

## Spoofing

- **Stolen password.** Sign-in is a password of 12 characters or more, plus a
  TOTP code once an authenticator is set up. Attempts are limited per client
  address, and ten wrong codes lock the second factor for 15 minutes. Sign-up is
  off until `AUTH_SIGN_UP_ENABLED` turns it on.
- **Phishing.** A passkey works for the exact host and nowhere else, and only if
  the device verified its user. It replaces password and code, so one without
  that check is refused ([ADR 0016](adr/0016-passkeys.md)).
- **Stolen session.** The cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` over
  HTTPS. Sessions are rows read on every request, never cached in the cookie, so
  ending one works at once. Sending money, adding an address or a passkey,
  changing roles and releasing money in the console need a step-up grant on top:
  a server-side row for one session and, where money is involved, for that exact
  amount and payee ([step-up](step-up.md),
  [ADR 0023](adr/0023-a-code-approves-one-payment.md)). A new address also waits
  out a cool-off before it can be paid.
- **Around step-up through the auth library.** Better Auth registers endpoints
  that would reveal the TOTP secret or turn the second factor off with only a
  session. The app serves a short closed list, and a test compares it with what
  the installed version has
  ([`served-endpoints.ts`](../src/server/auth/better-auth/served-endpoints.ts)).
- **Account recovery as the way in.** Whoever holds the mailbox, the phone or a
  photo of the backup codes can recover the account. So recovery ends every other
  session and blocks everything that leaves for `RECOVERY_HOLD_HOURS`. Nobody on
  staff can lift that ([recovery](auth/recovery.md),
  [ADR 0027](adr/0027-recovery-opens-the-door-not-the-safe.md)).
- **Social engineering of staff.** Removing a customer's second factor takes an
  admin, a second approver and the same hold
  ([runbook](runbooks/lost-second-factor.md)). Staff who recover their own account
  can only look and freeze meanwhile.
- **Account enumeration.** A password reset gives the same answer, in the same
  time, for every address. The lookup happens in background work.
- **CSRF.** Writes refuse a request the browser marks as cross-site, on top of
  the cookie's `SameSite`.
- **A machine credential in the console.** `/api/ops` takes a user session only.
  API keys work under `/api/partner` and nowhere else, are stored as SHA-256
  hashes, expire, and stop on the request after they are revoked
  ([ADR 0014](adr/0014-api-keys.md)).
- **Forged webhooks.** Signed by the Standard Webhooks spec over id, timestamp
  and body ([how to check one](integrations.md#checking-a-signature-in-node)).
- **Cron routes.** Constant-time comparison of `CRON_SECRET`. Without one the
  route answers 503 and runs nothing.

## Tampering

- **Double submit, replay, retry.** Four layers of idempotency, from the form to
  the ledger ([ADR 0005](adr/0005-four-layer-idempotency.md)). Follow-up work is
  an outbox event in the same transaction as the change, and provider calls carry
  a key made from the record and the step
  ([ADR 0006](adr/0006-postgres-outbox.md)).
- **Deciding on a stale record.** Writes name the version they were decided on,
  and an old one is 409 `STALE_RECORD`.
- **Skipping a step.** Each flow is a state machine that is asked before every
  move, and every move is a row in an append-only log.
- **Extra or odd input.** Path, query, body and response are checked against the
  route's zod contract. Bodies stop at 64 KiB. Amounts are strings parsed into
  `bigint`.
- **Editing the ledger.** Postgres keeps each balance row at or above its floor,
  refuses a journal that does not balance, and refuses `UPDATE` and `DELETE` on
  journals and entries, whoever types the SQL. It does **not** tie the two
  together. By hand you can still change a balance without a journal, or post a
  balanced journal that never moves the balances. Only the daily check finds
  either ([what the database does not check](ledger.md#what-the-database-does-not-check)).
- **Posting to TigerBeetle past the app.** Anyone who reaches its port can move
  anything in it. Let only the app and its scripts through
  ([before you start](ledger-tigerbeetle.md#before-you-start-on-it)).
- **Believing a provider too much.** A failed or missing screening answer never
  clears a withdrawal. It is retried or a hold opens
  ([errors](providers/README.md#errors)).
- **Framing and sniffing.** `X-Frame-Options`, `nosniff`, HSTS, referrer and
  permissions policies on every response
  ([`next.config.ts`](../next.config.ts)). The content security policy is weak,
  see the gaps.

### Supply chain

- pnpm installs only versions that have been public for seven days, and no
  package may run an install script unless it is listed
  ([`pnpm-workspace.yaml`](../pnpm-workspace.yaml)).
- Every GitHub Action is pinned by commit. Workflow tokens are read-only, except
  the one that uploads CodeQL results.
- Before a push and in CI, a leak scan compares commits, paths and names with a
  private denylist, and Gitleaks looks for secrets. `--no-verify` skips the
  local run.
- CodeQL reads our own code, not the packages, and does not fail the build.

## Repudiation

- **"That was not me."** Every console action writes an audit row in the
  transaction of the change: who, what, which record, the reason. The table
  refuses `UPDATE` and `DELETE`. A refused step-up is logged on its own
  connection, so the row survives the rollback.
- **Looking at a customer.** Opening a customer's page is audited once an hour
  for each member of staff. Opening a single transfer or order is not.
- **Step-up switched off.** `STEP_UP_ENFORCEMENT=off` is a deployment setting.
  While it is off, each request it lets through is logged as `critical` and the
  console shows a banner.
- **Request ids** help you read the log. Callers can choose them, so they prove
  nothing.

## Information disclosure

- **Tipping off.** A customer sees "in review" and never the rule, the list or
  the Travel Rule decision behind it. Every flow has a test for that. Applicants
  read what to change, not who was flagged.
- **Staff who are customers.** Their own records do not exist for them in the
  console ([how](ops.md#what-every-screen-shares)). A few totals still give
  something away, because they have to stay whole:
  - the sums and the outcome of a reconciliation day,
  - the journals that TigerBeetle and Postgres disagree on, by kind and
    reference,
  - an alert about a queue: if your own list is empty, something of yours may be
    in it.
- **Alerts in a chat.** No name, record or amount, and no count of what waits.
  The chat address and the heartbeat address are secrets.
- **Secrets in logs.** Audit rows are redacted on the way in. A 500 tells the
  caller nothing. Event errors are shown without the parameters of a query, and a
  bad setting is named at boot but not printed.
- **Names.** Owners of a business and Travel Rule parties live in tables whose
  rows can be deleted, and never in the append-only logs. A daily purge removes
  them when their time is up
  ([Travel Rule](flows/travel-rule.md#names-and-how-long-they-are-kept),
  [business](flows/business-onboarding.md#names-and-how-long-they-are-kept)).
  Customer search is a `POST`, to keep names out of access logs.
- **Partner API and webhooks.** They carry what the customer may see, without
  names. A held transfer is `in_review`.
- **Webhook URLs** may hold a token. The audit log keeps the host only, and
  auditors see the URL without its path.
- **Webhook secrets** are encrypted with AES-256-GCM under a key derived from
  `AUTH_SECRET`, and shown once.

`AUTH_SECRET` also signs session cookies and encrypts TOTP secrets. Replacing it
carelessly locks people out
([rotating a secret](runbooks/secret-rotation.md#auth_secret)). In production the
app refuses to start on the development value or on a placeholder.

## Denial of service

- **Floods.** Routes with a session have a rate limit for each caller and
  operation, counted in Postgres. `/api/health`, `/api/version`,
  `/api/openapi.json` and `/api/csp-report` have none. Put a limit at the
  platform in front.
- **One busy customer.** Money moves behind that customer's row lock. A request
  that cannot get it within three seconds gives its connection back and answers
  409 `RECORD_BUSY`.
- **Slow vendors.** Every provider call has a deadline, five seconds for most.
  The call runs inside a transaction and holds a connection and the record's lock
  for that long.
- **Poison events.** One that fails every retry is marked dead and blocks its own
  record only. An alert goes out, and an admin requeues it
  ([runbook](runbooks/stuck-background-work.md#3-a-dead-event)).
- **A hanging webhook endpoint.** Webhooks run after the money's work, but each
  timeout delays the next run by five seconds and the other endpoints behind it.
  Pause such an endpoint early
  ([runbook](runbooks/stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing)).

## Elevation of privilege

- **Customer to staff.** `defineRoute` checks the permission on every request. A
  test calls every route as every role.
- **Reviewer to admin.** Resolving transfers, ending orders, limits, roles,
  switches and keys are for admins. Auditors write nothing
  ([the matrix](ops.md#who-can-do-what)).
- **One insider.** With `SECOND_APPROVAL_FROM` set, releases, approvals and
  transfer exits from that amount up need maker-checker, and so does giving
  someone a role that can act. Amounts one person let through for a customer
  within 24 hours are added up, so splitting does not help. Unfreezing and
  removing a second factor always take two
  ([second approval](flows/second-approval.md)). **The setting is off by
  default.**
- **Own money.** No one can act on their own records or remove their own admin
  role.
- **A thief in the account.** Velocity limits over 24 hours and 30 days cover
  bank and chain together, and fresh deposits cannot leave yet
  ([what may leave](limits.md)). A freeze takes one reviewer. It ends every
  session, and no payout, order or conversion goes out once it has committed:
  each hand-over to a provider asks under the same row lock
  ([freezing](flows/account-freeze.md)).
- **SSRF through a webhook URL.** One function makes the call. It takes https
  only, resolves the name once, requires every address to be public, connects to
  the address it checked, and follows no redirect. It runs again on every try
  ([`send.ts`](../src/server/integrations/send.ts)).

## The demo

In demo mode anyone can be an admin, on purpose, so assume everything in that
database is public. What keeps it from hurting a real one:

- `DEMO_MODE` is off by default. Off, its routes answer 404, and the build check
  fails if demo code reached the bundle.
- On, the app refuses to start with a real provider or with sign-up open.
- The personas have public credentials. Outside demo mode the seed adds them only
  to a database on this machine.
- The nightly reset refuses a database that holds anyone the demo did not make.

Rate budgets, and what one visitor can do to another, are in
[demo mode](demo.md#guard-rails).

## Out of scope

The host, its network and the database server, with TLS, backups and encryption
at rest. The customer's device. What your regulator wants beyond these flows. And
real vendors: all of them are mocks, and
[an adapter has promises to keep](adr/0011-mock-providers-by-default.md#what-a-real-adapter-must-provide).

## Known gaps

**Fix before real customers**

- **No enforced content security policy.** Public pages only report, `/app` and
  `/ops` send none. A script that gets into the page can show one payment and
  collect the code for another. Step-up does not protect against that: neither
  the authenticator nor the passkey prompt shows the amount and payee.
- **No lockout per account.** Password guesses spread over many addresses are not
  stopped.
- **The mailbox is a key.** Email addresses are never verified and cannot be
  changed. Without a second factor, whoever reads the mail can set a new password.
  The hold delays the loss by a day, and its warning goes to the same mailbox.
- **Maker-checker is off** until you set `SECOND_APPROVAL_FROM`. Until then one
  admin can fail a parked payout that the bank did pay, give the customer the
  money twice, and accept the break. Even with it on, one admin ends orders at the
  broker and gives a customer role back alone.
- **Personal data is in plain columns:** names, emails, wallet addresses, identity
  answers, business owners. Of a bank account only the last four digits are kept.
- **The database role is trusted.** Triggers do not fire on `TRUNCATE` or schema
  changes, and the audit log has no copy elsewhere. Nothing here sets up a narrower
  role. Do that, and ship the log out.
- **Restoring a backup is manual.** With the ledger in Postgres, a restore forgets
  payouts the bank has made, the ledger still balances, no alert opens, and the
  customer can withdraw the money again. Follow
  [the runbook](runbooks/restoring-a-backup.md).
- **Errors page no one.** A 500 is a log line (`api.error`). There is no error
  tracker, no tracing and no on-call rota. Alerts cover money that stops
  ([what they leave out](alerts.md#what-it-leaves-out)), and a `critical` audit
  row alerts nobody.
- **CI is advice** until you make it a rule. Require its jobs on `main` and let
  the host wait for them. As set up, Vercel deploys on push, and migrates too with
  `MIGRATE_ON_DEPLOY`, before CI is done. Renovate is configured but off, and CI
  runs no dependency audit.

**Know about**

- **No absolute session lifetime.** Twelve idle hours end a session. One in use
  goes on.
- **A known password can lock the owner out.** Ten wrong codes lock the second factor
  for 15 minutes, as often as the attacker likes. A new password through the emailed
  link ends it.
- **No mail about a new passkey.** The owner sees it on the Security page only.
- **A freeze leaves the ways to sign in.** Whoever has them can come back and
  look, but moves nothing. Clear them before you unfreeze.
- **A timed-out provider call may have worked.** The console says so and names the
  key to ask about. If the vendor does not honor idempotency keys, a retry can pay
  twice.
- **Only the bank is reconciled.** Nothing compares the ledger with the custodian,
  the broker or the issuer.
- **Some returns cannot be booked.** A payout that staff marked settled has no
  bank reference, so its return shows as a break and is settled by hand
  ([why](reconciliation.md#a-return-nothing-can-book)).
- **Two staff accounts are two people.** Nothing notices when one human has both.
- **A business has one sign-in.** The applicant moves its money alone. An owner or
  director who works for you, and is not the applicant, can review their own
  company.
- **API keys** work from any address and read every customer's transfers. Their
  reads are not audited. A key outlives the admin who made it.
- **The webhook guard** allows any port. It cannot see that a public address
  forwards to a private one, and it passes every global IPv6 address, your own
  network's included. An outcome also reveals whether an internal name resolves.
  Use an egress proxy if that matters.
- **Webhooks repeat and arrive out of order.** Receivers must deduplicate on
  `webhook-id`.
- **Rate limits by address trust the platform's header.** Behind another proxy
  every client may look like one, or choose its own address. An IPv6 client counts
  as its /64.
- **The Travel Rule message is incomplete:** no originator address, document
  number or date of birth, and no verified name
  ([what is left out](flows/travel-rule.md#what-is-left-out)).
- **Auth0 and Clerk are stubs.** Wire password resets to the recovery hold, or
  recovery there skips it ([how](auth/recovery.md#with-another-provider)).
- **Local-only scripts look at the host in `DATABASE_URL`.** A remote database
  behind an SSH tunnel looks local to them.
