# Identity checks: `kyc`

The app opens a check, sends the customer to the vendor's hosted page and polls for
the result. It never sees the document or the selfie. The flow is in
[onboarding](../flows/onboarding.md), the interface in
`src/server/providers/kyc/port.ts`.

| Result       | The application goes to                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `pending`    | Stays, or `checking` once it is the vendor's turn                         |
| `approved`   | `approved`, or `in_review` when the customer is politically exposed       |
| `needs_info` | `needs_info`, or `in_review` when the product has no question for it      |
| `in_review`  | `in_review`, with the vendor's reason if it is in `REFERRAL_REASONS`      |
| `rejected`   | `rejected`. `retryAllowed` says whether they may apply again              |
| `expired`    | `expired`, as after a call that failed for good. The customer can reapply |

## The provider's reasons

A vendor declines with its own codes or words, and the reason columns take only
the product's. `reasonFromProvider` stores a known one as it is and any other as
`PROVIDER_REJECTED`, with the vendor's words beside it for staff. The customer hears
a reason only when it is on the product's list for them. To give a vendor's reason
a name and words, add it to `DECLINE_REASONS`.

The same goes for a request: the product can ask what is in `INFO_REQUESTS`, today
only `expected_activity`. Anything else goes to staff.

## The mock

Its hosted page is `/app/onboarding/check/[reference]`, marked as a sandbox, where
you pick how the check ends:

| Pick                      | Outcome         | What happens                                                                                                       |
| ------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------ |
| Approve                   | `approve`       | The check passes and the customer is verified. One who says they are politically exposed goes to a reviewer first. |
| Ask for one more thing    | `request_info`  | The check asks one more question. The customer answers it and sends the application again.                         |
| Send to a reviewer        | `refer`         | The check cannot decide. A member of staff approves or rejects it by hand.                                         |
| Decline, with another try | `decline_retry` | The check fails for a reason the customer can fix, and a new application may follow.                               |
| Decline for good          | `decline_final` | The check fails, and no new application is taken.                                                                  |
| Let it expire             | `expire`        | The check is never finished and runs out of time. A new application may follow.                                    |

The first pick stands, and the result follows after `MOCK_SETTLE_SECONDS`. Without a
pick the check closes after 30 minutes. With a real adapter the page and its route
answer 404.

## A real adapter

- Send customers back to `/app/onboarding` from the vendor's page.
- The key has the submission number in it: answers sent again after a request open
  a new check, and a retry does not.
- Store the vendor's reference and the outcome, never the document or the face. What
  the vendor keeps is personal data too, and belongs in your deletion process.
- Map the vendor's referral codes to `REFERRAL_REASONS`
  (`src/domain/onboarding/application.ts`), such as an unreadable document or a
  possible list match, and leave out what fits none. Unknown ones are not stored,
  since they can name someone.
