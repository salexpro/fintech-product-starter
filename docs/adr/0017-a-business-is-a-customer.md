# 0017: A business is a customer with one applicant

Status: accepted

Date: 2026-12-21

## Context

Businesses need to hold and move money here, not only people. A business
has a legal name, owners and people who run it, and often several who
act for it. Everything that moves money today points at a customer: the
ledger account `cust:<id>`, the transfers, the holds, the limits and the
rule that staff do not act on their own records. A customer has one user
(`customers.user_id` is unique), and step-up asks that user's own second
factor.

## Decision

- **A business is a customer of kind `business`.** It has the same one
  row, one user and one ledger account. No money flow reads the kind.
- **One applicant.** The person who applied is the only one who signs in
  for the business. The owners and directors are on the application and
  have no access.
- **An application of its own**, with its own states, tables and
  permissions, next to the one for people. The database ties each to the
  kind of its customer: both applications point at `(id, kind)`.
- **The kind is set once**, by the first draft of a business application,
  and only for someone with no identity application who is not verified.
- **A reviewer always decides.** The outside check reports, and clear
  checks approve nothing by themselves.
- **Names stay in two tables** whose rows can be deleted. The logs that cannot
  be edited hold ids, counts and codes.

## Alternatives

- **A company with members**, each with a role. It is what a business
  with a team needs, and it brings invitations, acting for someone else,
  limits by role and approvals by a second person. Each touches every
  money route. It can be added later as a table between users and
  customers.
- **One application table for both kinds**, with columns that are null
  for the other. The states differ, since a business has no hosted check
  and a person has no change asked by a reviewer, and half the checks in
  the database would be about which kind a row is.
- **Approve when every check is clear.** A register can say a company
  exists. It cannot say that the owners listed are all of them.

## Consequences

- A person who acts for a business and also wants an account of their own
  needs two sign-ins.
- Whoever holds the applicant's sign-in and second factor controls the
  money of the business. Nobody else in it can see or stop that here.
- Handing a business to another applicant is not built.
- Every business waits for a person, also a simple one. The queue is the
  price of that.
- The own-records rule knows the applicant, and not the owners, who have
  no user.
- A verified business cannot report a change of its owners or details.
