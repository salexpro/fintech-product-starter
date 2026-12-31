# Business onboarding: verifying a business

A business is a customer like any other, with one ledger account and one person
who signs in ([why](../adr/0017-a-business-is-a-customer.md)). It is verified
differently: the applicant says which company it is, who owns and controls it,
and why they may act for it. The checks report what they find, and staff always
decide.

It is a working flow to build on. It does not make a product comply with any
law.

Rules are in `src/domain/business`, the server side in `src/server/business`,
and the vendor is the [`kyb` provider](../providers/kyb.md).

## A person or a business

The first save of a business application makes the customer a business, for
good. The first Next is a save too, and the page says so before it. Only someone who is not verified and has no identity application can do
it, and whoever wants both needs two sign-ins. Each kind refuses the other's
writes (`CUSTOMER_IS_BUSINESS`, `CUSTOMER_IS_PERSON`), and Postgres holds to it
with a foreign key on the id and the kind together.

After the verification nothing else knows of businesses: deposits, orders and
the rest read `verified_at` and never the kind.

## What the applicant is asked

The company, picked from a made-up register (`src/domain/business/sandbox.ts`),
and the people: owners, people with control, directors and senior managers. For
each, their share, whether they control the business some other way, whether the
share is held through another company, and whether they are politically exposed.
As with [a person](onboarding.md#what-the-customer-is-asked), no document and no
date of birth. A real product replaces the input schema
(`src/domain/business/details.ts`) and keeps the rest.

Next saves the finished steps as a draft, behind the next step, so a reload or the
browser's Back loses none of them. A save that fails is not shown: the next one,
or the sending, carries it all.

The rules for owners are in `parties.ts`. Shares add up to 100% at most. At
least one person holds `BENEFICIAL_OWNER_THRESHOLD_BPS` (2500, which is 25%, by
default and at most) or has control some other way. With nobody like that, the
application says why and lists a senior manager. The default comes from
Regulation (EU) 2024/1624, articles 51 to 53 and 22(2), and the FATF
Recommendations, 24 and the note to 10. It is not legal advice.

## The application's states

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

`approved` is reached from a review and nowhere else, and only it touches the
customer.

The applicant sees the nine statuses of
[onboarding](onboarding.md#what-the-person-is-shown), which part to change when
a reviewer asks, and the reason of a rejection when they may hear it. They are
never told that someone was flagged, who, or why.

It moves as identity checks do: an outbox event opens the case, a sweeper
(`business.check`) asks for the findings and keeps the deadlines. Each sending
writes its company and people as new rows, so a reviewer sees what changed and
who was taken off. Staff are not shown an unsent draft. Answers to the writes
hold no names, since the idempotency record keeps them for a day.

## Staff

Reviewers and admins decide at `/ops/kyb` (`ops:kyb:decide`).

- **Approve** is refused with `KYB_CHECK_FAILED` while any check failed. A
  referred check or a flag needs a reason.
- **Ask for a change** names a part of the application.
- **Reject** takes a reason. Three allow another try and are told to the
  applicant. Two are final and are not.

The flags (`REVIEW_FLAGS`) are what no check would find: enough of the business
is not listed to hide an owner, a share is held through another company, the
applicant is not a director, no owner is named, someone is politically exposed,
or, after a check that was not clear, the company was swapped or someone taken
off the list. Those two look at every earlier sending of the customer.

The applicant never sees their own application in the console. A member of staff
who is one of the other people on it can read it and decide it
([known gaps](../security.md#known-gaps)).

## Names, and how long they are kept

Names are in `kyb_sendings` and `kyb_parties` and nowhere else, and a test reads
every table to hold it to that. The daily purge deletes a draft that was never
sent once it expires, and everything else about a business that was never
verified `KYB_RETENTION_DAYS` after its application ended (1827, five years).
The application, its states and its reason codes stay.

The records of a verified business stay whole. Their time would start when the
account closes, and closing one is not built.

## What is left out

- A change after approval: new owners or details cannot be reported.
- Documents, and a search in a real company register.
- Chains of companies, trusts and nominees. A share held through a company is
  only flagged.
- A review again after some time.
- More than one person signing in for a business.

## Trying it

As Sam Patel, open `/app/onboarding` and choose "For a business", then decide it
as Riley at `/ops/kyb`. [Which company ends how](../providers/kyb.md#the-mock).
