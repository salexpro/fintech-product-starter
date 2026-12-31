# Auth with Clerk

`AUTH_PROVIDER=clerk` selects a **stub**. The mapping of Clerk's claims is
written and tested, and the part that talks to Clerk is yours. Until then every
route that needs a session answers 503 `AUTH_NOT_CONFIGURED`. The SDK is not
installed.

`src/server/auth/adapters/clerk.ts` has `stepUpEvidenceFromClerk` (it reads
`fva`, the age of each factor in minutes), `clerkReverificationFor` (what to ask
Clerk for) and `credentialKindFromClerk` (only a session token counts as a
session).

**A single-use scope needs more work.** Clerk reports the age of a factor in
whole minutes, and the mapping builds the reference of the evidence from it. Two
requests with one reverification can get references a minute apart, and so two
grants. For a scope with a window that changes nothing. For `withdrawal:create`,
record the reverification on the server when it happens and use the id of that
record as the reference, before you rely on "spent once".

## Wiring it

1. **Install the SDK,** `@clerk/nextjs`, and add its settings to
   `src/server/env.ts` and `.env.example`, the way `AUTH_SECRET` is done.
2. **`getSession`** calls `auth()` and returns an `AuthSession`: user id,
   session id, name, email and expiry.
3. **`credentialKind`** returns `credentialKindFromClerk(tokenType)`.
4. **`stepUp.methods`** returns `['provider']` when the user has a second
   factor, and `[]` otherwise.
5. **`stepUp.verify`** returns `stepUpEvidenceFromClerk(sessionClaims, now)`, or
   `invalid_proof` when it is null.
6. **`sessions.revokeOthers` and `users`** go through `clerkClient`.
7. **The prompt.** Write a `StepUpUi` (`src/lib/auth/step-up-ui.ts`) that opens
   Clerk's reverification with `clerkReverificationFor(scope)`, asks for a fresh
   session token, and calls `POST /api/v1/step-up/verify` with
   `{ scope, request, method: 'provider' }`. Register it in place of
   `StepUpProvider`.
8. **The browser client.** Write an `AuthClient` on Clerk's components, and
   change the export at the bottom of `src/lib/auth/auth-client.ts`.
9. **The proxy.** Keep the redirect in `src/proxy.ts` for `/app` and `/ops`, and
   let Clerk's middleware run inside it.
10. **The test.** In `adapters.test.ts`, replace
    `describeUnwiredAuthAdapter('clerk', ...)` with
    `describeAuthAdapter('clerk', ...)`, against a test instance. The adapter is
    done when that suite passes.

## Before you go live

**Report every recovery to the app.** Clerk has its own screens for a lost
password or phone, and the app does not see them. Without a call from a webhook,
money can leave a minute after an account was recovered
([what to call](recovery.md#with-another-provider)).
