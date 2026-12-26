# Auth with Clerk

`AUTH_PROVIDER=clerk` selects the Clerk adapter. It is a stub: the part
that maps Clerk's claims to what this app needs is written and tested,
and the part that talks to Clerk is left to you. Until that is done,
every route that needs a session answers 503 with the code
`AUTH_NOT_CONFIGURED`, and the pages say the area is not set up.

The Clerk SDK is not installed. Nothing here contacts Clerk.

## What is already there

`src/server/auth/adapters/clerk.ts`:

| Function                  | What it does                                                                 |
| ------------------------- | ---------------------------------------------------------------------------- |
| `stepUpEvidenceFromClerk` | Reads `fva`, the age of each factor in minutes, from the session token       |
| `clerkReverificationFor`  | The reverification to ask Clerk for, from this app's scope policy            |
| `credentialKindFromClerk` | Only a session token counts as a session. API keys and machine tokens do not |

Their tests are in `src/server/auth/adapters/adapters.test.ts`.

Clerk calls step-up "reverification". It reports the age of the second
factor in whole minutes, so "3" can mean almost four minutes ago. The
mapping reads it as the older end. A grant can then be up to a minute
shorter than the policy allows, and never longer.

One limit follows from the whole minutes. The evidence carries a
reference so that one reverification makes one grant, and the mapping
builds it from the rounded time. Two requests with the same
reverification can therefore get references a minute apart. That is
fine for a scope with a time window, where a second grant changes
nothing. For a single-use scope such as `withdrawal:create`, record the
reverification on the server when it happens and use the id of that
record as the reference, before you rely on "spent once".

## Wiring it

1. **Install the SDK** (`@clerk/nextjs`) and add its settings to
   `src/server/env.ts`, with tests, the way `AUTH_SECRET` is done. Add
   them to `.env.example`.
2. **`getSession`.** Call `auth()` and return an `AuthSession`: the user
   id, the session id, name, email and expiry. Return null when nobody
   is signed in.
3. **`credentialKind`.** Return `credentialKindFromClerk(tokenType)`.
4. **`stepUp.methods`.** Return `['provider']` when the user has a
   second factor, and `[]` otherwise.
5. **`stepUp.verify`.** For the proof `{ method: 'provider' }`, return
   `stepUpEvidenceFromClerk(sessionClaims, now)`, or `invalid_proof`
   when it is null. The app turns the evidence into a grant, and refuses
   evidence that is older than the window of the scope.
6. **`sessions.revokeOthers`** and **`users`.** Use `clerkClient`.
7. **The prompt in the browser.** Write a `StepUpUi` (see
   `src/lib/auth/step-up-ui.ts`) that opens Clerk's reverification with
   `clerkReverificationFor(scope)`, asks for a fresh session token, then
   calls `POST /api/v1/step-up/verify` with
   `{ scope, request, method: 'provider' }`. Register it in place of
   `StepUpProvider`.
8. **The browser client.** Write an `AuthClient`
   (`src/lib/auth/auth-client.ts`) on top of Clerk's components, and
   change the export at the bottom of that file. Clerk's own sign-in
   component replaces the app's form.
9. **The proxy.** Clerk has its own middleware. Keep the redirect in
   `src/proxy.ts` for `/app` and `/ops`, and let Clerk's run inside it.
10. **Move the test.** In `adapters.test.ts`, replace
    `describeUnwiredAuthAdapter('clerk', ...)` with
    `describeAuthAdapter('clerk', ...)` and give it a harness that can
    make users and sessions in a test instance. The adapter is done when
    that suite passes.

## Getting back into an account

Clerk has its own screens for a forgotten password and a lost phone, so the app's
are off with it (`recovery` is null in the adapter). What the app adds is not
theirs to do: after a recovery nothing leaves the account for a day. **The app
has to be told of each one**, from a webhook, or money can leave a minute after it.
[What to call](recovery.md#with-another-provider).

## What does not change

The routes, the pages, the step-up guard, `step_up_grants`,
`user_roles` and the idempotency and audit code. They only know the
`AuthAdapter`.

Grants stay in this app's database with Clerk too. Clerk's
reverification proves the factor. The grant says what it was for, and
for a withdrawal, that it was used once.
