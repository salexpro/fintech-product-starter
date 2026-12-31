# Auth with Auth0

`AUTH_PROVIDER=auth0` selects a **stub**. The mapping of Auth0's claims is
written and tested, and the part that talks to Auth0 is yours. Until then every
route that needs a session answers 503 `AUTH_NOT_CONFIGURED`. The SDK is not
installed.

`src/server/auth/adapters/auth0.ts` has `stepUpEvidenceFromAuth0` (it needs
`mfa` in `amr` and an `auth_time`), `credentialKindFromAuth0` (a
machine-to-machine token counts as an API key) and `AUTH0_STEP_UP_REQUEST` (what
to ask Auth0 for).

## Wiring it

1. **Install the SDK,** usually `@auth0/nextjs-auth0`, and add its settings to
   `src/server/env.ts` and `.env.example`, the way `AUTH_SECRET` is done.
2. **`getSession`** returns an `AuthSession`: `sub` as the user id, `sid` as the
   session id, name, email and expiry. Verify the token before you read a claim.
3. **`credentialKind`** returns `credentialKindFromAuth0(claims)`.
4. **`stepUp.methods`** returns `['provider']` when the user has MFA, and `[]`
   otherwise.
5. **`stepUp.verify`** reads the claims of the current token and returns
   `stepUpEvidenceFromAuth0(claims)`, or `invalid_proof` when it is null.
6. **`sessions.revokeOthers` and `users`** go through the Management API.
7. **The prompt.** Write a `StepUpUi` (`src/lib/auth/step-up-ui.ts`) that asks
   Auth0 for a token with `AUTH0_STEP_UP_REQUEST` and then calls
   `POST /api/v1/step-up/verify` with `{ scope, request, method: 'provider' }`.
   Register it in place of `StepUpProvider`.
8. **The browser client.** Write an `AuthClient` whose `signIn` sends people to
   Auth0, and change the export at the bottom of `src/lib/auth/auth-client.ts`.
9. **The test.** In `adapters.test.ts`, replace
   `describeUnwiredAuthAdapter('auth0', ...)` with
   `describeAuthAdapter('auth0', ...)`, against a test tenant. The adapter is
   done when that suite passes.

## Before you go live

- **Report every recovery to the app.** Auth0 has its own screens for a lost
  password or phone, and the app does not see them. Without a call from a log
  stream, money can leave a minute after an account was recovered
  ([what to call](recovery.md#with-another-provider)).
- **Roles** are in `user_roles`, keyed by the `sub`. Keep them there, or read
  them from a claim in `getSession`.
- **The seed cannot create users in Auth0.** Make them in the dashboard and give
  them roles in the console.
