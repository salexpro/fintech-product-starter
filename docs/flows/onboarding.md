# Onboarding: verifying a customer's identity

A new customer can look around and cannot move money until their identity is
verified. Onboarding is a few questions, an identity check with a provider, and
a decision. An approval verifies the customer in the same transaction, which
opens deposits, withdrawals, trades and conversions.

Rules are in `src/domain/onboarding`, the server side in
`src/server/onboarding`, and the vendor is the
[`kyc` provider](../providers/kyc.md). A business goes through
[a flow of its own](business-onboarding.md).

## What the customer is asked

Every answer is a choice from a fixed list: the country they live in, their
employment, where their money comes from, whether they are politically exposed,
and, only when a check asks for it, how much they expect to move each month.
There is no free text, no date of birth, no address and no document, because
this app runs as a public demo and must not collect what visitors type about
themselves.

**A real product collects much more,** as the law of each country requires: a
date of birth, an address, a tax number, a document and a selfie. That is
personal data. It needs a lawful basis, a retention period, encryption, access
that is logged and limited, and a way to erase it. Keep it out of the audit log
and the transitions log, which cannot be edited: store an id there, and the data
where it can be deleted.

## The application's states

```mermaid
stateDiagram-v2
  [*] --> draft: the customer starts
  draft --> submitted: sent
  submitted --> hosted_check: the check is opened
  submitted --> expired: the provider refused to open one
  hosted_check --> checking: the customer finished the check
  hosted_check --> approved
  hosted_check --> needs_info
  hosted_check --> in_review
  hosted_check --> rejected
  hosted_check --> expired: nobody finished it in time
  checking --> approved
  checking --> needs_info: the provider asks one more thing
  checking --> in_review: the provider cannot decide, asks what the product cannot, or the customer is politically exposed
  checking --> rejected
  checking --> expired: no answer within seven days
  needs_info --> submitted: answered and sent again
  in_review --> approved: a reviewer approves
  in_review --> rejected: a reviewer rejects
  approved --> [*]
  rejected --> [*]
  expired --> [*]
```

- A customer has one open application at a time, held by a partial unique index.
- Whether a decline allows another try comes from its reason. An unreadable
  document can be sent again. Suspected fraud cannot.
- A provider that asks for something the product has no question for sends the
  application to a reviewer with `INFO_REQUEST_UNKNOWN`. A reason the product
  does not know is stored as `PROVIDER_REJECTED`, with the provider's words
  beside it for staff.

### What the person is shown

`onboardingStatusOf` turns those states into nine statuses that say whose turn
it is, such as `being_checked`, `more_needed` or `with_reviewer`. A declined
customer is told whether they may try again. A verified one is `approved`
whatever is on file.

A decline names its reason only when the customer may hear it. Telling someone
that they are suspected of fraud helps nobody but a fraudster. The timeline
carries fixed words per state, and no reason code, reviewer or provider
reference.

## How it moves

1. **Submit** saves the answers and sends the application, with its outbox
   event, in one transaction. It answers `being_checked` and never an outcome.
2. **The event's handler opens the check** under
   `kyc-session:<applicationId>:<submission>`, so a retry or a requeue reaches
   the same check.
3. **The `onboarding.check` sweeper asks for the result,** every 3 seconds at
   first, then every 15, then every minute.
4. **The deadline is the sweeper's.** Seven days after a sending it closes the
   application as `expired` with `CHECK_TIMED_OUT`. One held back by an
   unfinished event is counted as `stuck` instead
   ([the runbook](../runbooks/stuck-background-work.md)).
5. **An approval calls `verifyCustomer`** in the same transaction. The provider's
   approval is not enough for someone who says they are politically exposed. That
   application goes to a reviewer with `DECLARED_EXPOSED`, as FATF
   Recommendation 12 asks for a person to look.

## Staff

An application the provider cannot decide, or from someone who is politically
exposed, waits at `/ops/kyc` with its reason first. Reviewers and
admins decide it (`ops:kyc:decide`), and an auditor reads it
([the console](../ops.md)). A decision takes a reason when it declines, and the
version the reviewer saw. It needs no step-up code, since it moves no money.

Nobody sees their own application in ops, whatever their role. The list leaves
it out, and the page and a decision answer 404 as for an id that does not exist.
They could otherwise read a decline reason a customer must never be told. A
refused decision about oneself is kept in the audit log.

A "Yes" stays. A customer who takes it back in a later sending or a new
application still goes to a reviewer (`declared_exposed`).

## Trying it

Sign in as Sam Patel, open `/app/onboarding`, choose "For myself" and send the
answers. The mock's check is a page of this app where you pick the outcome, and
the result comes `MOCK_SETTLE_SECONDS` later. Pick "Send to a reviewer" and
decide it as Riley Chen at `/ops/kyc`. A check nobody finishes closes after 30
minutes.

Sam's verification survives a re-seed. To start over, run
`docker compose down -v`, then migrate and seed.
