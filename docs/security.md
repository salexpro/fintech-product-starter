# Threat model

What can go wrong in this app as it is built, what answers each threat,
and where that answer is in the code. It is sorted by the six STRIDE
headings, and ends with what is out of scope and the gaps that are
known and not closed. To report a problem, see
[SECURITY.md](../SECURITY.md).

## What is worth protecting

- **Money and its record.** Balances, the ledger that explains them,
  and the guarantee that a movement happens once and only as its flow
  allows.
- **Who may act.** Sessions, second factors, step-up grants and roles.
- **What staff decide**, and the trail that shows who decided it.
- **What customers tell the product**: identity answers, bank accounts
  and addresses.
- **What other systems of the business are trusted with**: API keys,
  which read every customer's transfers, and the signing secrets of
  webhook endpoints, which make a webhook look genuine.
- **The deployment's secrets**: `AUTH_SECRET`, `CRON_SECRET`,
  `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and, once wired, provider
  credentials, and the repository's secrets: `CRON_SECRET` again, for
  the scheduled workflows, and `LEAK_DENYLIST`, the leak scan's list.

## Where trust changes

| Boundary                          | Who is on the other side             | What the app relies on                                      |
| --------------------------------- | ------------------------------------ | ----------------------------------------------------------- |
| Browser and app                   | Customers, staff, anyone             | A session cookie, a fresh code for sensitive actions        |
| Scheduler and cron route          | The platform's cron, a workflow      | `CRON_SECRET` as a bearer token                             |
| Other systems and the partner API | The business's own systems           | An API key with scopes, on read-only routes of their own    |
| App and a webhook endpoint        | A URL an admin typed                 | A signature, and a guard on where the call may go           |
| App and Postgres                  | The database, one role               | Constraints and triggers that hold whatever the code does   |
| App and providers                 | Outside services, mocks by default   | Ports, deadlines, idempotency keys, answers read as data    |
| Staff and customers               | A member of staff who is a customer  | Permissions, a gate per action, own records hidden          |
| Code and its supply               | Packages, GitHub Actions, committers | Pinned versions, a wait before install, scans before a push |

## Spoofing

- **Someone signs in as another person.** Sign-in is an email, a
  password of at least 12 characters and, once set up, a code from an
  authenticator app. Better Auth limits its endpoints per client
  address, with the counts in Postgres, and counts wrong codes at
  sign-in. Wrong passwords meet only that limit per address: no account
  is locked after many of them (see the known gaps). Sign-up is off
  unless `AUTH_SIGN_UP_ENABLED` turns it on.
  [Better Auth](auth/better-auth.md),
  [`auth.ts`](../src/server/auth/better-auth/auth.ts)
- **A passkey is misused.** A passkey signs a person in with no password
  and no code, so the device has to say that it checked a fingerprint, a
  face or a PIN. One without that is refused, at sign-in, at step-up and
  when it is added. It works for the exact host of the site and no
  other, which is what stops a look-alike page. A challenge is random,
  for one session and one purpose, and is used up by the first try. The
  sign-in page says nothing about who has a passkey, and every refused
  one gets the same answer.
  [ADR 0016](adr/0016-passkeys.md),
  [`passkeys.ts`](../src/server/auth/better-auth/passkeys.ts)
- **A stolen session adds a passkey, and so stays.** Adding one takes a
  fresh code of its own, and an authenticator app the person confirmed
  before. No enrolment can start while the step-up kill switch
  is on: one that a code had already paid for can still finish, within
  its five minutes. Removing
  one takes a code too, and all of it is audited. Sessions a removed
  passkey opened stay open until the person signs them out, which the
  page says.
- **A made-up passkey makes the server call an address.** The library
  that checks a new passkey follows the revocation address in a
  certificate for some formats. The app asks for no certificate, and
  refuses one that brings it before the library sees it.
- **A session outlives its owner's intent.** The cookie is HttpOnly and
  SameSite=Lax, and Secure with a `__Secure-` name when the site is
  served over HTTPS. Every request reads the session row, with no copy
  cached in the cookie, so a session that is ended stops at once. A
  session ends after 12 hours without use.
- **A stolen session does something sensitive.** A withdrawal, a new
  address, signing out other sessions, a role change and the riskier
  ops actions need a step-up grant: a row for one user, one session and
  one scope, made only by a fresh code or a passkey. A code works once, and a user
  has ten tries in ten minutes. A new address also waits out a cool-off,
  24 hours by default, before money can go to it. For a payment the grant
  is for that payment alone (see [Tampering](#tampering)).
  [Step-up](step-up.md),
  [ADR 0009](adr/0009-step-up-grants-on-the-server.md),
  [the list of addresses](flows/withdrawal.md#the-list-of-addresses)
- **Somebody else is in the account.** One reviewer or admin freezes it
  with a fresh code. Once that has committed, no payout, no order and no
  conversion goes to a provider any more: each hand-over asks about the
  customer with a lock that the freeze has to wait for, and a test freezes at
  every step and at the same moment. Every session and every unused code of
  the user ends with it.
  [Freezing an account](flows/account-freeze.md),
  [the runbook](runbooks/account-takeover.md),
  [`standing.ts`](../src/server/customers/standing.ts)
- **A thief comes in through the way back in.** Whoever holds the mailbox,
  the phone or a photo of the backup codes can recover an account as its
  owner would. So a recovery opens the account and not the money: for 24
  hours nothing leaves it, a payment that was on its way included, and the
  owner gets a mail for each step. A new password takes the link and the
  second factor. A link is random, kept as a hash, good once and for 20
  minutes. A backup code is kept as a `scrypt` hash, good once, counted with
  the wrong codes of the app, and approves nothing. Each step ends every
  other session in its own transaction, with a sign-in that is under way at
  that moment. A request that was under way in one leaves no app, no passkey
  and no backup codes.
  [Getting back into an account](auth/recovery.md),
  [ADR 0027](adr/0027-recovery-opens-the-door-not-the-safe.md),
  [`record.ts`](../src/server/recovery/record.ts),
  [`late-sign-in.ts`](../src/server/auth/better-auth/late-sign-in.ts)
- **Somebody finds out who has an account.** Asking for a new password is
  answered the same for every address. The route writes the address down and
  looks nobody up, so there is no difference in time either: background work
  does the rest and deletes the address. A person has three links at a time at
  most.
  [The link](auth/recovery.md#the-link)
- **Somebody with the password locks the owner out.** Ten wrong codes lock the
  codes at sign-in for 15 minutes, and they can do it again. A new password
  through a link is not stopped by that lock and ends it. The link has a count
  of its own: 15 guesses an hour for whoever reads the mail as well.
  [The link](auth/recovery.md#the-link)
- **Somebody talks staff into it.** Taking the second factor of a customer
  away takes an admin, who says how the identity was checked again, and a
  second person. The password stays, the owner is told, and nothing leaves
  for a day. Nobody on staff can end that hold.
  [The runbook](runbooks/lost-second-factor.md)
- **A member of staff is taken over by a recovery.** For the same 24 hours
  they can look and freeze an account, and the console takes no other change
  from them. The route builder asks, so no route can leave it out.
  [`define-route.ts`](../src/server/http/define-route.ts)
- **A stolen session uses the identity provider's own endpoints.**
  Better Auth registers endpoints that would show the authenticator
  secret, turn the second factor off or end other sessions with no
  step-up, and add or delete a passkey. The app serves a closed list of
  seven and answers 404 to the rest, and a test asks the installed version for every endpoint it
  has. Its code check is refused inside a session, so a signed-in session
  cannot use it to guess codes outside the step-up limit. At sign-in,
  Better Auth's own limits apply, and its offer to trust a browser for 30
  days without a code is refused.
  [ADR 0008](adr/0008-auth-behind-an-adapter.md#only-the-endpoints-the-app-uses-are-served),
  [`served-endpoints.ts`](../src/server/auth/better-auth/served-endpoints.ts)
- **Another site makes the browser send a write.** Besides the
  SameSite cookie, every write route that needs a session refuses a
  request that the browser marks as cross-site (`Sec-Fetch-Site`, or
  `Origin` when that is missing) with 403 `CROSS_SITE_REQUEST`. Better
  Auth checks the origin of its own endpoints against
  `NEXT_PUBLIC_SITE_URL`.
  [`define-route.ts`](../src/server/http/define-route.ts)
- **Someone calls a cron route.** The caller sends `CRON_SECRET` as a
  bearer token, compared in constant time. Without the setting the
  routes answer 503 and run nothing.
  [Routes for schedulers](api.md#routes-for-schedulers),
  [`cron-auth.ts`](../src/server/http/cron-auth.ts)
- **A machine credential reaches the console.** A route under
  `/api/ops/` takes only a person's session, whatever the roles of
  anything else (`OPS_SESSION_REQUIRED`), and a credential that cannot
  show a prompt is refused by step-up.
  [What a request goes through](api.md#what-a-request-goes-through)
- **In the demo, anyone is anyone.** A visitor becomes a demo person
  with one click, on purpose. The route takes a person's key and never a
  credential, gives a real session of the visitor's own, takes 20 a
  minute from one address, and answers 404 outside demo mode. A visitor can also start
  as a new customer of their own, within a cap per address and a cap
  per day, and only once the database is the demo's.
  [The demo page](demo.md#the-demo-page)
- **A demo person's public password is typed into the form.** In demo
  mode nobody signs in with a password: the password form's endpoint,
  and the start of enrolment, are not served over HTTP, and the sign-in
  page points to `/demo`. Sign-in with a passkey is not served either.
  So nobody reaches a demo person's second
  factor with their password. Better Auth's lockout of a second factor
  after wrong codes is off in demo mode, for everyone, since the
  library cannot exempt one user: the personas' secrets are public, so
  the lock would protect nothing for them and would let one visitor
  lock out every other. With demo mode off the form and the lockout are
  on.
  [Signing in with a password in demo mode](demo.md#signing-in-with-a-password-in-demo-mode),
  [`served-endpoints.ts`](../src/server/auth/better-auth/served-endpoints.ts)
- **A new customer's password is guessed.** Nobody types it. It is
  worked out on the server from the visitor's id with the app's
  `AUTH_SECRET`, stored only as Better Auth's hash, and never sent. The
  server signs the visitor in with it, and gives it to Better Auth again
  when the visitor sets up an authenticator app.
  [Starting as a new customer](demo.md#starting-as-a-new-customer)
- **A leaked API key reads transfers.** A key opens the three read-only
  routes under `/api/partner` and nothing else, and only for the scopes
  it holds. It is kept as a SHA-256 hash and shown once, so a copy of
  the database opens nothing. It expires after the days chosen, and a
  revocation stops it on the next request, with no code asked first.
  [ADR 0014](adr/0014-api-keys.md)
- **A key and a session cross over.** `defineRoute` refuses, when a
  contract is defined, a route under `/api/partner` that takes anything
  but a key, and a key on any other route. A partner route reads the
  `Authorization` header only, so a session cookie sent along opens
  nothing there, and an ops route refuses a credential that is not a
  person's session. [`contract.ts`](../src/server/http/contract.ts)
- **Someone guesses a key or times the check.** The secret is 32 random
  bytes. The hash is compared in constant time, an unknown prefix is
  compared against a fixed hash, and every refusal reads the same.
- **Someone forges a webhook.** Each one is signed with the endpoint's
  secret by the Standard Webhooks spec, tested against the spec's own
  vector, and [integrations.md](integrations.md#checking-a-signature-in-node)
  gives the receiver the check.

## Tampering

- **A request carries more than its contract allows.** Path, query and
  body are checked against the route's zod contract, a body is at most
  64 KiB of JSON, and the handler's answer is checked on the way out.
  Amounts are decimal strings read strictly into `bigint`, never floats.
  [The API](api.md#what-a-request-goes-through),
  [ADR 0003](adr/0003-money-as-bigint.md)
- **A retry or a replay does the work twice.** A write that moves money
  takes an idempotency key. The answer is stored with the work in one
  transaction, a second request with the key gets that answer, the
  record keeps the key under a unique index, and a journal is posted
  once by its hash. A stored success is not replayed for a record that
  has failed since. A replay is answered before the step-up check, so a
  retry of a write that went through gets its answer, and the work does
  not run again. [ADR 0005](adr/0005-four-layer-idempotency.md)
- **An action lands on a record that changed.** A row that people act
  on carries a version that the database moves on every update. A write
  names the version it was decided on, and an old one is 409
  `STALE_RECORD`. [Rows that people act on](api.md#rows-that-people-act-on)
- **A balance goes negative, or a posted entry changes.** Balances
  move only through journals that balance for each asset. Postgres
  checks it again: `CHECK` constraints keep each balance at or above its
  floor, a deferred trigger checks that each journal balances, and
  triggers refuse an `UPDATE` or `DELETE` of a journal or an entry.
  These hold for a query typed by hand as well as for the app.
  [Invariants](ledger.md#invariants)
- **What the ledger does not refuse.** A balance row changed by hand
  within its floor: the balances are a cache of the entries, and only
  `health()`, which compares each balance with the sum of its entries,
  finds the change. `TRUNCATE` and schema changes, since row triggers do
  not fire for them. A balanced pair of entries added by hand to an old
  journal.
  [What the database does not check](ledger.md#what-the-database-does-not-check)
- **Someone posts to TigerBeetle past the app.** With the ledger there,
  the database that holds the money has no sign-in. Whoever reaches its port
  can read all of it and move any of it. It refuses a balance below zero and
  any change of a transfer, and it does not know who asks. Only the network
  keeps people out: let the app and its scripts reach that port and nothing
  else, and nobody else the disks of its replicas. The ledger's health shows
  a balance that no journal explains, and only afterwards.
  [What it needs](ledger-tigerbeetle.md#before-you-start-on-it)
- **A record jumps to a state its flow does not allow.** Each flow
  declares its states and moves as a state machine and asks it before
  every move, and every move is a row in a log that refuses `UPDATE`
  and `DELETE`. [`state-machine.ts`](../src/domain/shared/state-machine.ts)
- **A visitor changes a demo person for everyone.** Every visitor who
  picks Jordan is the same Jordan. In demo mode the routes refuse, with
  `DEMO_PERSON_FIXED`, a change to a persona's roles, setting up or
  confirming an authenticator, signing out the other sessions, removing
  an address the demo world gave them, known by its name and address,
  the checks of onboarding, and a business application. They also refuse any role
  change on the world's made-up customers, and taking the customer role
  from anyone. Turning the second factor off and changing the password
  are not served in any mode. An emergency stop or a paused type of
  event turns itself back off after ten minutes, as the system, and one
  switch, any of them, can be turned on each hour, so nothing is held
  back more than ten minutes in any hour.
  [What makes a demo person cannot change](demo.md#what-makes-a-demo-person-cannot-change)
- **A visitor works another visitor's tour as shared staff.** Every
  visitor who picks Riley is the same Riley. In demo mode each browser
  holds a journey: a random id in an httpOnly cookie, beside an HMAC of
  it under a key derived from `AUTH_SECRET`. The server reads only a
  value it signed, and on HTTPS the cookie has the `__Host-` prefix, so
  a page of a sibling subdomain cannot plant one. A transfer, order,
  conversion, or identity or business application a customer write makes keeps a
  hash of the journey of the browser that made it, and a hold belongs
  to the journey of its transfer. An ops
  action on such a record, and requeueing a dead event of one, is open
  only from a browser that holds the same journey: anyone else sees the
  record, and the screen and the API refuse with `DEMO_OTHER_TOUR`. The
  staff roles of a visitor's new customer stay open: Morgan sets a
  person's roles as a whole set, so another visitor as Morgan can ask
  for a staff role for that new customer, or remove one the visitor
  added. A role that can act is given only once a second person, such as
  Riley, approves it.
  [Each tour belongs to its browser](demo.md#each-tour-belongs-to-its-browser)
- **The tour shows one visitor the payment of another.** That a tour is
  on is a mark in a cookie the browser writes, so anybody can make one
  up. It says when the tour began and how far it got, and nothing else.
  Which payment the tour's bar follows comes from the journey above,
  which only the server can sign. The bar only reads: a payment is
  released on its own page, through the same gate as any other.
  [The tour](demo.md#the-tour)
- **A grant is reused or changed.** A trigger allows one change to a
  grant, its `consumed_at`, once. A single-use grant is spent in the
  transaction of the write it unlocks, so of several requests that race
  for it, one gets through.
- **A code given for one payment sends another.** The code for a
  withdrawal, a new address, a release, a resolve, a role change or
  another person's request is asked for that one request. The server
  keeps a digest of all it says with the grant, and works it out again
  from what arrives. Another amount or another payee is refused as if
  there were no code. A device with a passkey signs the digest too. What
  this cannot do is prove what the person saw (see the known gaps).
  [What a code covers](step-up.md#what-a-code-for-one-request-covers),
  [ADR 0023](adr/0023-a-code-approves-one-payment.md)
- **Follow-up work is lost or done twice.** An outbox event is written
  in the transaction of the change that causes it. Its database effects
  commit with the event marked done, events of one record run in order
  under a lock, and a call to a provider carries a key made from the
  record and the step, so a second call is recognised.
  [ADR 0006](adr/0006-postgres-outbox.md)
- **A provider's answer is trusted too far.** A provider is reached only
  through its port. Its failures become a `ProviderError` with a code,
  and a check that cannot get an answer does not clear a withdrawal: the
  call is tried again or a hold opens.
  [Providers](providers/README.md#errors),
  [screening errors](providers/screening.md#errors)
- **The page is framed or its content sniffed.** Every response sends
  `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy, a
  permissions policy that turns off the camera, the microphone, location
  and payment, `Cross-Origin-Opener-Policy`, and HSTS for two years.
  The public pages also send a content security policy that reports
  violations to `/api/csp-report` and blocks nothing yet (see the known
  gaps). [`next.config.ts`](../next.config.ts)
- **A webhook is caught and sent again, or changed on the way.** The
  signature covers the id, the timestamp and the body, so a changed
  body fails the check, and a receiver refuses a timestamp more than
  five minutes away. A repeat inside those minutes has a `webhook-id`
  the receiver has seen. [Webhooks](integrations.md#webhooks)

### Supply chain

- **A malicious package version.** pnpm installs only versions that have
  been public for 7 days. A package that runs an install script fails
  the install until it is on the allow list with a reason, and CI
  installs from the lockfile as it is.
  [`pnpm-workspace.yaml`](../pnpm-workspace.yaml)
- **A changed GitHub Action.** Every action is pinned by commit, and
  each workflow's token can only read. The one exception is the CodeQL
  job, whose token can also write code scanning results.
  [The workflows](../.github/workflows)
- **A mistake in the code that a reader misses.** CodeQL reads the
  TypeScript, the JavaScript and the workflow files on each pull
  request, on `main` and weekly, with GitHub's `security-extended`
  queries. They are the default ones plus some of lower severity and
  precision, so expect a few false alarms. The job passes whatever it
  finds: the findings are in a check that GitHub adds to the pull
  request, and they block a merge only where the repository's settings
  require that check. [The CodeQL workflow](../.github/workflows/codeql.yml)
- **Something private reaches the public repo.** Before every push, and
  again in CI, the leak scan checks each commit, tag, path, file and ref
  name the push would publish against a denylist kept outside the repo,
  and asks for a review of each new binary. Gitleaks scans for secrets;
  a finding that is not one goes into
  [`.gitleaksignore`](../.gitleaksignore) by its fingerprint, with the
  reason beside it. The scan cannot read text inside compressed files,
  and a push made with `--no-verify` skips the hook.
  [`leak-scan.mjs`](../scripts/leak-scan.mjs),
  [the security workflow](../.github/workflows/security.yml)

## Repudiation

- **A member of staff denies a decision.** Every action in the console
  writes an audit row in the transaction of the change: who, what,
  which record, a severity that is higher for the riskier actions, and
  the note when the action asks for one, chosen from a fixed list.
  [The ops console](ops.md)
- **The request id is taken as proof.** A row also keeps the request id,
  which ties it to the log lines of the same request. Outside demo mode
  a caller may send its own, so the id helps to read the log and proves
  nothing about who asked. In demo mode the server always makes its
  own.
- **A refusal leaves no trace.** A request refused for want of a
  step-up still writes its audit row, on a connection of its own, so
  the row survives the rollback. Each wrong code is a row too.
- **The kill switch hides what went through.** `STEP_UP_ENFORCEMENT=off`
  is an environment setting, not something the app can change. While it
  is off, every request it lets through writes an audit row at
  `critical`, the server says so at boot and the console shows a banner.
  [The kill switch](step-up.md#the-kill-switch)
- **Nobody can say who looked at a customer.** The page with everything
  about one customer writes an audit row when it is opened, once an hour
  for each member of staff. The pages of single records, such as a
  transfer, write none.
- **The log is edited afterwards.** The audit log refuses `UPDATE` and
  `DELETE`, and a grant row records how and when a code was checked.
  Work done by a schedule is written with the actor `system`.
  [`src/server/audit`](../src/server/audit)
- **Who opened a door for another system.** Making, rotating and
  revoking a key, and adding an endpoint or giving it a new secret, are
  audited with high severity and the person who did it. Pausing and
  resuming an endpoint and sending a delivery again are audited too. A
  row holds the key's prefix or the endpoint's host, never a secret or
  a whole URL. A read by a key is not audited (see the known gaps).

## Information disclosure

- **A customer learns why they were held.** The customer's timeline is
  built from the moves of a record through a function that names what
  to show, from a short public list of states. A hold reads as in
  review, never as the rule or the list that caused it, and a test per
  flow checks that no internal state gets through.
  [A timeline for the customer](api.md#a-timeline-for-the-customer),
  [what the customer sees](flows/screening-holds.md#what-the-customer-sees)
- **A member of staff reads their own records.** They do not exist to
  them in the console: lists and counts leave them out, and a page or
  an action about one answers 404 before anything else is said.
  [What every screen shares](ops.md#what-every-screen-shares),
  [`own-records.ts`](../src/server/ops/own-records.ts)
  One thing is left: the sums of a day in
  [reconciliation](reconciliation.md) are whole for everyone, so a
  member of staff who is a customer can see that some amount is missing
  from the lists. The outcome of a day goes by the same sums, so a day
  whose only open break is about their own account says that a break is
  open, for someone else in ops, and lists none. A proof with a hole in
  it would prove nothing. For the same reason, with the ledger in
  TigerBeetle, the journals it and Postgres do not agree on are listed and
  counted for everyone, by kind and reference and with no name or amount.
  An alert about a queue is there for everyone as well. It does not say how
  many wait or since when, but somebody whose own list is empty can tell that
  something of theirs is in there.
- **An alert carries a customer's data to a chat.** A message says what is
  wrong with the platform and links to the console. It has no name, no record
  and no amount, and does not say how many wait. A test reads the words of
  every one for numbers: only the one about a quiet flow has some, how many
  payments usually come. The address of the chat and of the watcher outside are
  secrets: neither is in a log line, an error or an answer.
  [Alerts](alerts.md#from-a-problem-to-a-message)
- **A difference with the bank is hidden.** A break is ended only by an
  admin with a fresh code, with a reason from a list and an audit row.
  Accepting one posts nothing and leaves the amount in every later day,
  and a match of unequal amounts is refused by the database.
  One person can still do two steps that belong to two, below the
  amount of `SECOND_APPROVAL_FROM` and whenever it is not set. An admin can
  mark a parked payout failed, which gives the customer the money back,
  although the bank did pay it. The bank's line then has a transfer that
  has ended, and the same admin can accept it as explained. The amount
  stays in every later proof as accepted, and both steps are in the audit
  log under one name, but the break leaves the open ones and nobody is
  asked to look. From the amount on, someone else has to approve the
  first step, so no one admin can do both. Below it, read the accepted
  amounts of a day, not only its open breaks.
  Accepting a late return as a loss works the same way: keeping the
  deposit settled leaves the customer money the bank took back, and takes
  a second person from the amount on.
  [How a break ends](reconciliation.md#how-a-break-ends)
- **A role reads more than it needs.** Permissions are plain data with a
  test of the whole matrix. A detail page sends postings only to a role
  that reads the ledger, events only to one that reads the outbox, and
  the audit trail only to one that reads the audit log.
  [Who can do what](ops.md#who-can-do-what)
- **A secret reaches a log, an audit row or a screen.** Audit rows are
  redacted on the way in. An event's error is shown in words, never as
  a stack, a query's parameters or a provider's raw answer. A 500 tells
  the caller nothing and logs the cause with the request id. A setting
  that stops the boot is named, never printed. Bank accounts are shown
  masked. [`redact.ts`](../src/domain/audit/redact.ts),
  [`last-error.ts`](../src/domain/outbox/last-error.ts),
  [errors](api.md#errors)
- **A name or an email address ends up in an access log.** Staff look for
  a customer by either, and servers, proxies and browsers keep the URL of
  a request. So what they type goes out in the body, and is in no URL.
  [Customers](ops.md#customers)
- **The names behind a business outlive their purpose.** They are kept
  in two tables whose rows can be deleted, and never in the audit log, the
  transitions log, the outbox, the idempotency records or a log line,
  which a test checks by reading every table. A daily purge removes them
  for a business that was never verified.
  [Names, and how long they are kept](flows/business-onboarding.md#names-and-how-long-they-are-kept)
- **A send goes out before the Travel Rule is met.** The handler that
  hands a payout to the custodian asks for a satisfied record, whichever
  way the transfer came to it, and parks a send without one. Tests try
  each way: resumed from parked, requeued, released, with the record
  cancelled, and from before the records.
  [No way around it](flows/travel-rule.md#no-way-around-it)
- **The names in a Travel Rule record spread.** They are in one table
  whose rows can be deleted, and on the address. The logs that cannot be
  edited hold ids and codes, a write answers without them, and what a
  vendor says when a call fails is dropped, which a test checks by
  reading the tables. Only a role that decides reads them. A daily purge
  deletes them five years after the send ended, unless set otherwise.
  [Names, and how long they are kept](flows/travel-rule.md#names-and-how-long-they-are-kept)
- **A customer learns that someone looks at their send.** A Travel Rule
  review reads as any other wait, "Checking the recipient's details", and
  a rejection as any other failure.
  [What the customer reads](flows/travel-rule.md#what-the-customer-reads)
- **An applicant learns who was flagged.** They read which part of a
  business application to change, never that a check failed, for whom or
  why. [Business onboarding](flows/business-onboarding.md#the-applications-states)
- **The demo people's credentials reach the browser.** They are public
  on purpose and still kept in a server-only module. ESLint refuses the
  import from browser code, a test reads the imports of every client
  module and of `src/lib` and fails if one reaches `src/server`, and the
  same test checks that the OpenAPI document and the generated client
  hold none. The build check reads the client bundle and the
  prerendered pages for them, with demo mode on and off.
  [The personas](demo.md#the-personas),
  [`credentials.test.ts`](../src/server/demo/credentials.test.ts)
- **One visitor reads what another typed.** Demo visitors share the
  same people and data. Every field a visitor can fill is a choice from
  a list, a number, or a value that is checked against a pattern or
  never shown to anyone else, and the guard rails list each one. An
  ACUSD address is the one value a visitor types that staff screens
  show: a visitor could type a real wallet's, and every visitor acting
  as staff would see it. The demo is for made-up values.
  [Guard rails](demo.md#guard-rails)
- **The demo's staff screens show more than a visitor needs.** In the
  demo anyone can be Morgan or Avery, so everything the console shows
  is public there. In demo mode the last error of an event that was not
  a provider's is one fixed sentence instead of its first line, since a
  database error can name a host or a role.
  [The staff screens are public in the demo](demo.md#the-staff-screens-are-public-in-the-demo)
- **Private pages are indexed.** `/app`, `/ops`, `/api` and `/sign-in`
  answer with `X-Robots-Tag: noindex`, and `robots.txt` asks crawlers to
  stay out of them and of `/demo`. [Guard rails](demo.md#guard-rails)
- **The partner API or a webhook says too much.** A transfer is read in
  the view its customer sees, so a held one is `in_review` and nothing
  says why. A test holds the partner API to that. A webhook carries ids,
  the type, the state, the amount and the time, nothing more, so one
  sent to the wrong place says little.
  [The partner API](integrations.md#the-partner-api)
- **A webhook URL holds a token.** The audit log keeps an endpoint's
  host only, and the console shows the whole URL to those who manage
  integrations. Those who only read them see `/…` in place of its path
  and query.
- **The console reads a page through an endpoint.** A try records a
  short reason, the status and the time taken. What the endpoint
  answered is read up to 16 KB and thrown away, never kept or shown, so
  a URL that leads to an inside page shows nothing of it.
- **A secret is shown again.** A new key or signing secret is in the
  first answer only. The idempotency record keeps null in its place, so
  a replay does not hold it. The console holds it in the page's state
  only, in no query, URL or storage, and a rotation's answer leaves
  React Query's mutation cache as soon as it is shown. Signing secrets
  are kept encrypted with AES-256-GCM, under a key derived from
  `AUTH_SECRET` and bound to the endpoint's id.

### Secrets and the boot

- `validateEnv` checks every setting at boot and stops the app on a bad
  one, naming the setting and never its value.
  [`env.ts`](../src/server/env.ts)
- In production it refuses values that still look like placeholders,
  the public development `AUTH_SECRET`, and a database without an
  `AUTH_SECRET`.
- `AUTH_SECRET` signs the session cookies and encrypts the stored
  authenticator secrets. Replacing it signs everyone out and makes every
  authenticator unreadable. Backup codes go on working.
  [Rotating a secret](runbooks/secret-rotation.md)
  has the steps for it, `CRON_SECRET` and the database password.
- Settings are documented by name, never by value.

## Denial of service

- **A flood of requests.** Every route that needs a session has a rate
  limit per caller and operation, counted in Postgres so every instance
  shares it. A public route with a limit counts per address. Not every
  public route has one: `/api/health`, `/api/version` and
  `/api/openapi.json` have none, and `/api/csp-report`, which is outside
  `defineRoute`, takes a report of at most 16 KiB and has none either.
  A route's own limit per address reads the address as the budgets
  below do, so a new address in one IPv6 block, or a port, is not a
  new count. In demo mode the amounts of deposits, withdrawals, orders
  and conversions are capped, and budgets of writes sit on top: 100 in
  ten minutes per address and 500 in a UTC day, 40 per session, and
  1,000 per person across every visitor as a backstop. A route's own
  limit is counted per session there too, and so is a demo person's
  used step-up code, so one visitor, or a script, cannot spend what the
  others sharing a persona have. The password form is not served in
  demo mode, and no password is hashed when a visitor picks a persona:
  the demo makes the session on the server. A password is checked, and
  hashed, when a new customer is made and when they start setting up
  an authenticator app. The starts are bounded per visitor and so per
  address: five in all per new customer, ten in ten minutes per
  session, and five new customers a day from one address, with the
  write budgets on top. An address bounds one caller on IPv4 only
  today: on IPv6 one /64 block counts as one address, and a holder of
  a larger range has many. [docs/deploy.md](deploy.md) adds a rate
  limit at the platform, before the app.
  [`rate-limit.ts`](../src/server/http/rate-limit.ts),
  [guard rails](demo.md#guard-rails)
- **A large body.** A request body over 64 KiB is refused before it is
  read in full.
- **A provider that hangs.** Every call has a deadline per kind, five
  seconds for screening, after which it counts as a timeout to try
  again. Calls are made inside the caller's transaction, so a hung
  vendor holds that transaction and its row locks until the deadline,
  and no longer.
  [The deadline](providers/README.md#the-deadline)
- **Background work crowds out requests.** A run has a time budget, the
  outbox gets at most part of it, one kick runs at a time in a process,
  and the mocks use a pool of their own.
  [ADR 0007](adr/0007-background-work-on-serverless.md)
- **One bad event blocks everything.** An event that fails every try is
  marked dead and holds back its own record only. The console shows it,
  [an alert](alerts.md) tells somebody, a requeue sends it again, and an
  emergency stop halts all background work. [The runbook](runbooks/stuck-background-work.md#2-the-emergency-stop)
- **A slow or dead endpoint holds up other work.** Webhook tries run
  in an outbox lane of their own, after the money's work and with what
  is left of the run, and no transfer waits for one to commit. But a
  try makes its call inside its event's transaction, holding a
  database connection and two row locks for up to the five second
  deadline, and one kick runs at a time in a process. So each try of an
  endpoint that hangs can delay the next run of background work, the
  money's included, by up to five seconds, and the lane is first in,
  first out, so the webhooks of other endpoints wait behind it. At most
  ten endpoints are active, which bounds what one event sets off, and
  the runbook says to pause a hanging endpoint early.
  [ADR 0015](adr/0015-outbound-webhooks.md),
  [the runbook](runbooks/stuck-background-work.md#5-a-webhook-endpoint-that-keeps-failing)
- **A key floods the partner API.** Each key has 120 requests a minute
  for each route, and its last use is written at most once a minute.

## Elevation of privilege

- **A customer reaches the console.** The route's permission is checked
  first on every request, the console's layout reads the session on the
  server, and a test calls every route as every role. The proxy that
  sends a visitor without a cookie to sign-in is a shortcut, not the
  check. [`src/proxy.ts`](../src/proxy.ts),
  [`permissions.ts`](../src/domain/authz/permissions.ts)
- **A reviewer acts beyond the role.** Resolving a parked transfer,
  ending an order at the broker, polling a conversion again, requeueing
  a dead event and the switches of background work are for admins only.
  A reviewer decides holds, identity reviews, business reviews and Travel
  Rule records. Releasing a hold and approving a record send a withdrawal
  on its way, and each asks for a fresh code. An auditor
  holds no write at all. Tests check each of these rules.
  [Who can do what](ops.md#who-can-do-what)
- **One member of staff releases a large amount alone.** With
  `SECOND_APPROVAL_FROM` set, a release, an approved Travel Rule record
  and the end of a parked transfer need a second person from that amount
  on, and so does giving a role that can act. The database refuses an
  approval by the person who asked. What one person let through for a
  customer in the last 24 hours is added up, so parts do not go round it.
  Off by default.
  [A second person's approval](flows/second-approval.md)
- **An account is emptied in many small payments.** What leaves is limited
  over 24 hours and over 30 days, for bank and chain together, and the sums
  are read behind the customer's row, so requests at the same moment do not
  slip past. A deposit cannot leave for the first days, while the bank can
  still take it back. Raising a customer's limits takes an admin with a
  fresh code, and a second person while `SECOND_APPROVAL_FROM` is set.
  [What may leave](limits.md)
- **One member of staff lets a frozen account go on.** An admin asks, and
  somebody else always has to approve, whatever `SECOND_APPROVAL_FROM`
  says. What was stopped stays stopped: a payment that was on its way when
  the account was frozen waits for a decision of its own, and that takes two
  people as well from the amount of `SECOND_APPROVAL_FROM` on.
  [ADR 0026](adr/0026-one-person-freezes-two-let-it-go-on.md)
- **Somebody in the account keeps a freeze waiting.** A freeze waits for the
  call to a provider that is under way. Payouts and requests that come after
  it stand in line behind it, however many there are.
  [Why nothing leaves afterwards](flows/account-freeze.md#why-nothing-leaves-afterwards)
- **Someone changes their own access.** A role change needs
  `ops:roles:assign`, which only admins hold, and a fresh code. An admin
  cannot remove their own admin role, and every change is audited.
- **Staff act on their own money.** Each gate of a customer's record
  keeps an own-record rule as its last, behind the 404 the route answers
  first. [Gates and actions](ops.md#gates-and-actions)
- **A step-up check is skipped.** One guard reads grants, and only the
  route builder calls it, which a test enforces. It fails closed: a
  grant it cannot read is a 503, never a pass.
  [`step-up-guard.ts`](../src/server/auth/step-up-guard.ts)
- **A customer acts without the right to.** Every write that moves
  money asks one function whether the customer may, inside the write,
  with the customer row locked, so a restriction that lands at the same
  moment is seen. [Routes for customers](api.md#routes-for-customers)
- **A demo feature runs in a real deployment.** Demo mode is off unless
  `DEMO_MODE` is `on`. Off, every demo route answers 404 and the demo
  scripts refuse. On, the app refuses to start unless every provider is
  the mock, sign-in is Better Auth with sign-up off, the database and
  the cron secret are set, and `AUTH_SECRET` is a value of its own and
  not the public development value. The page at `/demo` and the tour's
  bar are not in a product's build at all, and the build check fails when
  they are.
  [When it refuses to start](demo.md#when-it-refuses-to-start),
  [the build check](demo.md#the-build-check)
- **The demo's top-up makes money in a product.** Signing in as Jordan or
  Dana on `/demo` fills up a balance that has run low. Only that route
  does it, and it answers 404 outside demo mode. It knows these two people
  and fixed amounts, and nothing a visitor sends changes either. Two
  arrivals at once take turns, so it happens once. It is a balanced
  journal of a kind of its own, with an audit row.
  [When a balance runs low](demo.md#when-a-balance-runs-low)
- **The demo people reach a real database.** They sign in with public
  credentials, so they must never exist where real accounts do.
  Outside demo mode `pnpm db:seed` adds them only to a database on this
  machine, and `pnpm persona:fund`, which posts money with no transfer
  behind it, runs only there. In demo mode `pnpm db:seed` does not run,
  and `pnpm persona:fund` runs only on a database that is the demo's and
  holds nobody the demo did not make.
  [`seed.ts`](../scripts/db/seed.ts),
  [`persona-fund.ts`](../scripts/dev/persona-fund.ts)
- **The nightly reset empties the wrong database.** It runs only when
  demo mode is on, the database holds its `demo_meta` row, and its
  people are only the ones the demo makes: the personas, the world's
  made-up customers and the visitors. All three are checked in its own
  transaction, the last under a lock of the tables of people. The row
  is written by the first build, which a new deployment makes through
  the reset route, and which `pnpm demo:seed` makes on a local
  database. Both refuse a database that holds anyone but the demo
  people, and change nothing in it. A row stays once written, so a
  former demo database that now serves a product is protected by the
  third check, not by the row, which the demo's sign-in and its new
  customers make too. So a deployment is set up without a
  script or a production secret on a laptop.
  [The demo database](demo.md#the-demo-database),
  [the reset](demo.md#the-reset)
- **A webhook URL points the app at its own network.** An admin types
  the URL, and the app calls it from inside. One function makes that
  call: https only, the name resolved once and every address checked to
  be public (no private, loopback, link-local, metadata, shared,
  multicast or reserved range, no IPv4 written as IPv6), the connection
  made to the address that was checked, no redirect followed, and one
  deadline. It is checked on every try, not once when the URL is saved,
  and unit tests cover a name that resolves to a private address and
  the odd ways an address can be written. What it does not stop is
  under [known gaps](#known-gaps).
  [`send.ts`](../src/server/integrations/send.ts),
  [`addresses.ts`](../src/server/integrations/addresses.ts)
- **A visitor to the demo sends webhooks out.** In demo mode the URL is
  fixed and every try goes to a sink inside the app, whatever an
  endpoint holds.
  [Demo mode](demo.md#webhooks-go-to-a-sink-inside-the-app)

## Out of scope

- Real money and real providers. Every provider in this repo is a mock.
  A real adapter keeps its own credentials and must keep the promises in
  [ADR 0011](adr/0011-mock-providers-by-default.md#what-a-real-adapter-must-provide).
- The hosting platform, the network and the database server: TLS,
  network floods, backups, encryption at rest, and which privileges the
  app's database role has.
- A person's own device and browser, phishing and other social
  engineering.
- What a regulator asks of a real product beyond the flows built here.
  [Onboarding](flows/onboarding.md) lists what a real product has to
  collect and protect.

## Known gaps

Stated plainly, as they are today:

- **The content security policy only reports.** It covers the public
  pages and blocks nothing, and `/app` and `/ops` send none yet.
- **No absolute session lifetime.** A session ends after 12 hours
  without use, and one in use goes on.
- **A page that lies is believed.** The amount and the payee of a payment
  are shown by the page that asks for the code, and by nothing else: not by
  the authenticator app, and not by the passkey window of the browser. A
  script that got into the page could show one payment and ask for a code
  for another. Closing that takes a second screen that shows the payment.
- **No lockout per account.** Wrong passwords are limited per client
  address only, so guesses spread over many addresses are not stopped by
  locking the account.
- **The mailbox is a key.** An address is never confirmed by a mail, and
  cannot be changed. For somebody with no second factor, whoever reads their
  mail can set a new password. The hold keeps the money for a day, and the
  mail about it goes to the same mailbox.
- **Nobody is told of a new passkey.** It takes a fresh code of the app. The mail
  is for recoveries and for new backup codes.
- **A hosted provider recovers without the hold.** With Auth0 or Clerk the app
  does not hear of a new password until somebody wires it
  ([how](auth/recovery.md#with-another-provider)).
- **An owner on staff can read and decide the application they are named
  in.** Only the applicant has a sign-in the app ties to a business. A
  member of staff who is an owner or a director of it, and not the
  applicant, is not kept from it, nor from its transfers.
- **One person holds a business's money.** The applicant's sign-in and
  second factor are all it takes, and nobody else in the business can
  see or stop a withdrawal.
- **One person decides, unless the setting is on.** Without
  `SECOND_APPROVAL_FROM` a release, a resolve and a new admin take one
  person and a code. Ending an order at the broker always does.
- **A customer can be made payable again by one admin.** Giving back the
  customer role needs nobody else. A payout that already stopped with
  `CUSTOMER_NOT_PAYABLE` then takes a second person to go on, from the
  amount on. One that has not reached its last check goes out as if
  nothing had happened.
- **Two people can be one.** One person with two staff accounts counts as
  two. Parts that are spread over more than a day, or over two people, are
  not added up. [What it leaves out](flows/second-approval.md#what-it-leaves-out)
- **A freeze leaves the ways to sign in as they are.** It ends sessions and
  not a password, a passkey or an authenticator app. Somebody who has them
  signs in again and sees everything, and moves nothing. The person who
  approves that the account goes on is told to ask about it. Staff can take
  the second factor away while an account is frozen.
- **A call that ran out of time may still be carried out.** The provider
  took it before the freeze and answers nobody. The console says that it may
  have, and whom to ask.
- **Only the bank's records are compared.** `health()` checks the ledger
  against itself, and [reconciliation](reconciliation.md) checks it
  against the bank's statements. Nothing compares it with the records of
  the custodian or the broker.
- **One kind of return is found and not booked.** When the bank sends
  back a transfer the app has no bank reference for, such as a payout
  staff marked settled, the break shows it, and the customer's money is
  settled outside the app.
  [A return nothing can book](reconciliation.md#a-return-nothing-can-book)
- **The database role is trusted.** Row triggers do not stop
  `TRUNCATE` or a schema change, so the ledger and the audit log are
  only as safe as the privileges of the role the app connects with. The
  audit log has no copy outside the database.
- **Limits per address trust a header.** The client address comes from
  a header the hosting platform's proxy writes. Behind a proxy that
  passes the client's own header through, a caller can choose the
  address and so the bucket its requests count in.
- **A persistent visitor can still slow the demo for others.** A script
  spread over many addresses can spend a demo person's backstop of
  writes, or the 500 new customers of a day. One IPv6 block counts as
  one address, and a holder of a large range has many. Each lasts only
  while someone keeps at it, and the nightly reset ends it.
- **The world's records are open to every visitor.** A visitor's own
  records can be worked only from their browser, but the ones the demo
  world made carry no journey, by design. One visitor as Riley or
  Morgan can decide or resolve all of them, until the reset builds them
  again.
- **The free plan can pause the demo.** A project on the hosting
  platform's free plan can be paused when it uses up its allowance for
  the month, by visitors or by a flood. The demo is then down until the
  month ends or the plan changes. [docs/deploy.md](deploy.md) says how
  to be told before.
- **Every refused request still costs the database.** Rate limits are
  counted in Postgres, and nothing filters a flood before the app.
- **Not everything bad tells a person.** A dead event and a ledger that does
  not add up send a message, once `ALERTS_PROVIDER` is set
  ([alerts](alerts.md)). A `critical` audit row only shows in the log. There
  is one channel, nobody is on call by turns, and there is no tracing.
- **Customer data is stored in plain columns.** Names, emails, wallet
  addresses, identity answers, the owners of a business and the names in
  Travel Rule records are not encrypted field by field. A whole bank account
  number is never stored: a hold keeps its last four digits.
- **The Travel Rule message is short of what the rules ask for.** The
  sender's address, document number and date of birth are not collected,
  the ledger address and the institution it leaves from are not said, and
  a person's name is checked against no document.
  [What is left out](flows/travel-rule.md#what-is-left-out)
- **Scripts trust the settings they are run with.** The seed and
  `persona:fund` tell a database on this machine from the host in
  `DATABASE_URL`, and demo mode from `DEMO_MODE`, as they are given. A
  remote database reached through a tunnel on this machine looks local
  to them, outside demo mode.
- **A retry is only as safe as the provider's idempotency.** Every call
  that moves money carries a key, and a provider that answers a
  repeated key as it did the first time acts once. One that does not
  can act twice. A transfer refused on a retry is parked for a person.
  A transfer whose retry is taken and later fails still gives the money
  back, though the first try may have gone through. So does an order or
  a conversion refused on a retry.
- **An API key works from anywhere, for every customer.** A key is not
  tied to an address or a client certificate, and it reads every
  customer's transfers: there are no tenants. A read by a key is not in
  the audit log, only in the platform's log of requests. A key also
  outlives the admin who made it: nothing revokes or flags it when that
  admin loses the role.
- **The webhook guard has limits.** Any port is allowed, and a public
  address that forwards to a private one, such as an open proxy, cannot
  be told apart. Every IPv6 global unicast address passes, so in a
  deployment whose own network uses such addresses, the hosts beside
  the app can be reached through a webhook. A deployment that needs
  more sends webhooks through an egress proxy with an allow list of its
  own.
- **A try tells whether an inside name resolves.** Its outcome says
  whether the name in the URL resolved from where the app runs, though
  nothing is sent to a name that is not public. An admin can type names
  to learn which exist inside, and every member of staff who reads the
  area sees the answers.
- **Signing secrets live with the app.** They are decrypted in the app
  to sign, with a key derived from `AUTH_SECRET`, so whoever holds the
  database and that secret can sign webhooks. A replaced `AUTH_SECRET`
  stops every endpoint until it gets a new secret.
- **A webhook can arrive twice, and out of order.** Delivery is at
  least once, and each delivery is retried apart. Send again asks for
  no fresh code, works on a delivered webhook too and can be repeated
  once each round ends, always with the same `webhook-id`. A receiver
  that does not skip a `webhook-id` it has seen can book a transfer
  twice.
- **The other identity providers are stubs.** The Auth0 and Clerk
  adapters refuse every call until they are wired.
- **Supply chain rules reduce the risk, not remove it.** A version
  older than 7 days can still be malicious, and package signatures and
  provenance are not checked. CodeQL looks for known patterns in this
  repo's own code. It does not read the packages, and it does not know
  the product's rules, such as who may release a hold.
