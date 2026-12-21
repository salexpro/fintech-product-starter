# Business onboarding: verifying a business

A business is a customer like any other, with one ledger account and
one person who signs in. What differs is how it is verified: the
applicant says which company it is, who owns and controls it, and why
they may act for it. The checks report what they find, and a member of
staff always decides. Until then the business cannot move money.

Nothing here makes a product comply with any law. It is a working flow
to build one on.

- The rules: `src/domain/business`
- The server side: `src/server/business`
- The provider: `src/server/providers/kyb`, described in
  [docs/providers/kyb.md](../providers/kyb.md)
- The tables: `kyb_applications`, `kyb_sendings` and `kyb_parties` in
  `src/server/db/schema/kyb.ts`
- The page: `/app/business`. For staff, `/ops/kyb`
- Why a business is a customer with one applicant:
  [ADR 0017](../adr/0017-a-business-is-a-customer.md)

## A person or a business

`/app/onboarding` asks first who the account is for. Asking changes
nothing. The first save of a business application makes the customer a
business (`customers.kind`), in the same transaction and with an audit
row. It cannot be undone, and only someone who is not verified and has
no identity application can do it. Whoever wants both needs two
sign-ins.

Each kind refuses the other's writes, with `CUSTOMER_IS_BUSINESS` or
`CUSTOMER_IS_PERSON`. The database holds to it as well: an application
points at the customer's id and kind together, so Postgres refuses the
wrong application, and a change of kind once there is one.

Everything after the verification is the same for both. The eligibility
rules read `verified_at` and never the kind, so deposits, withdrawals,
orders and conversions know nothing of businesses.

## What the applicant is asked

1. **The company**, picked from a made-up register
   (`src/domain/business/sandbox.ts`).
2. **The applicant**: the name of their sign-in, the country they live
   in, why they may act for the business, and the questions below.
3. **The other people**, picked from the same register: owners, people
   with control, directors and senior managers.

About everyone: the share they hold, whether they control the business
some other way, whether they are a senior manager, whether the share is
held through another company, and whether they are politically exposed.

There is no document, birth date, home address or ID number, because
this app runs as a public demo. The server stores what the register
says as text, as it would store what a person typed, so a real product
replaces the input schema (`src/domain/business/details.ts`) and keeps
the rest. It also collects more, as the law of each country asks, and
all of it is personal data.

### Owners

`src/domain/business/parties.ts` holds the rules a sending has to meet:

- The shares add up to 100% at most.
- At least one person holds `BENEFICIAL_OWNER_THRESHOLD_BPS` or more, or
  has control some other way. The setting is in hundredths of a percent,
  2500 (25%) by default and at most. An application keeps the threshold
  it was sent under.
- With nobody like that, a reason says why, and a senior manager is on
  the list.

The default comes from public sources: Regulation (EU) 2024/1624,
articles 51 to 53 and 22(2), and the FATF Recommendations, 24 and the
note to 10. The setting is not legal advice.

## The application's states

The machine is `businessApplicationMachine` in
`src/domain/business/application.ts`.

```mermaid
stateDiagram-v2
  [*] --> draft: the applicant saves
  draft --> submitted: sent
  draft --> expired: untouched for 30 days
  submitted --> checking: the case is open
  submitted --> expired: the provider refused to open one
  checking --> in_review: the checks have reported
  checking --> expired: no answer within seven days
  in_review --> approved: a reviewer approves
  in_review --> rejected: a reviewer rejects
  in_review --> needs_info: a reviewer asks for a change
  needs_info --> submitted: changed and sent again
  needs_info --> expired: untouched for 30 days
  approved --> [*]
  rejected --> [*]
  expired --> [*]
```

`approved` is reached from a review and from nowhere else. An approval
calls `verifyCustomer` in its own transaction. No other move touches the
customer, so a business that was rejected, or whose application ran out
of time, is as unable to move money as before.

A customer has at most one application that is still going. The writes
about one customer take the lock of the customer row first, a
reviewer's decision too, so two first drafts at the same moment make
one. A partial unique index says the same.

The applicant is shown the nine statuses of
[onboarding](onboarding.md#what-the-person-is-shown), in words for a
business (`src/domain/business/status.ts`). They read which part to
change when a reviewer asks, and the reason of a rejection when it is
one they may hear. After an expiry they read whether they left it or the
checks could not be finished, and nothing of the provider. They are never told that someone was flagged, who,
or why.

## How it moves

1. **The writes.** `PUT /api/v1/business/draft` saves the parts answered
   so far. `POST /api/v1/business/submit` saves them all and sends, in
   one transaction with the transition, an audit row and the outbox
   event. Both answer with the application's id and its status, and no
   more: the idempotency record keeps an answer for a day and must not
   hold a name. The page reads `GET /api/v1/business` for the rest.
2. **Opening the case.** The handler of `kyb_application.submitted`
   calls `openCase` with the key `kyb-case:<applicationId>:<submission>`.
3. **Asking for the findings.** The `business.check` sweeper queues
   `kyb_application.check_due` on the schedule identity checks have. The
   handler stores what was found about the company and each person, and
   passes the application to a reviewer, whatever it says.
4. **The deadlines.** The same sweeper closes an application the provider
   left without an answer for seven days, and one the applicant left
   untouched for thirty.

A sending writes its company and its people as new rows, with the number
of the sending. What was reviewed stays as it was, so a reviewer sees
what changed, and who was taken off. What the applicant saves in between
is the draft of the next sending: staff are not shown it, and an
application left unfinished keeps the company and people that were
checked.

## Staff

| Route                                                        | Permission       | Who holds it             |
| ------------------------------------------------------------ | ---------------- | ------------------------ |
| `GET /api/ops/v1/kyb/applications`                           | `ops:kyb:read`   | reviewer, admin, auditor |
| `GET /api/ops/v1/kyb/applications/{applicationId}`           | `ops:kyb:read`   | reviewer, admin, auditor |
| `POST /api/ops/v1/kyb/applications/{applicationId}/decision` | `ops:kyb:decide` | reviewer, admin          |

- **Approve** is refused with `KYB_CHECK_FAILED` while the check of the
  company or of anyone listed failed. When something was only referred,
  or is flagged, it needs a reason from `KYB_APPROVE_REASONS`.
- **Ask for a change** names a part of the application from
  `KYB_CHANGE_REQUESTS`.
- **Reject** takes a reason from `KYB_REJECT_REASONS`. Three allow
  another try and are told to the applicant. Two are final and are not.

The flags (`REVIEW_FLAGS`) are what no check would find: enough of the
business is not listed to hide an owner, a share is held through another
company, the applicant is not a director, no owner is named, someone
says they are politically exposed, or a company was swapped, or someone
taken off the list, after a check that was not clear. The last two look
at every earlier sending of the customer, also in an application before
this one, and the swapped company is shown with what its check found.

The applicant never sees their own application in the console, whatever
their role, as with [identity reviews](onboarding.md#staff). The other
people on an application have no sign-in the app knows of. A member of
staff who is one of them, and not the applicant, can read it and decide
it ([threat model](../security.md#known-gaps)).

## Names, and how long they are kept

The names of a business and of its people are in `kyb_sendings` and
`kyb_parties`, and nowhere else: not in the audit log, the transitions
log, the outbox, the idempotency records, the log lines or the mock's
store. A test reads every table to hold it to that.

The daily clean-up (`src/server/business/purge.ts`) deletes every sending
of an application that ended without the business ever being verified,
with its company and people, and a draft that was never sent:

- one that was never sent, as soon as it has expired;
- any other, `KYB_RETENTION_DAYS` after it ended: 1827, five years,
  unless set.

The application, its states and its reason codes stay. The records of a
verified business stay whole. Their time would start when the account
closes, and closing one is not built.

## What is left out

- **A change after approval.** A verified business can read its record
  and cannot report new owners or details.
- Documents, and a search in a real company register.
- Chains of companies, trusts and nominees. A share held through a
  company is only flagged.
- A review again after some time.
- More than one person signing in for a business.

## Try it

On the demo page, choose "Start as a business". Pick Example Bakery,
list Marta Sol as the second owner and send. Then press Switch person,
continue as Riley in the same browser, open Business reviews and approve
or reject it. A change you ask for ends there: the demo has no way back
to a customer a visitor started, and both screens say so. Dana
Ortiz is a business that was approved already, with money to move.

Locally, sign in as Sam Patel, open `/app/onboarding` and choose "For a
business". Which company and which person ends how is in
[the register](../providers/kyb.md#the-mock).
