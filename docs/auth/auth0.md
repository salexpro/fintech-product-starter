# Auth with Auth0

`AUTH_PROVIDER=auth0` selects the Auth0 adapter. It is a stub: the part
that maps Auth0's claims to what this app needs is written and tested,
and the part that talks to Auth0 is left to you. Until that is done,
every route that needs a session answers 503 with the code
`AUTH_NOT_CONFIGURED`, and the pages say the area is not set up.

The Auth0 SDK is not installed. Nothing here contacts Auth0.

## What is already there

`src/server/auth/adapters/auth0.ts`:

| Function                  | What it does                                                                |
| ------------------------- | --------------------------------------------------------------------------- |
| `stepUpEvidenceFromAuth0` | Reads `amr` and `auth_time`. Evidence needs `mfa` in `amr` and a time       |
| `credentialKindFromAuth0` | A machine-to-machine token (`gty: client-credentials`) counts as an API key |
| `AUTH0_STEP_UP_REQUEST`   | What to ask Auth0 for: the multi-factor `acr_values` and `max_age: 0`       |

Their tests are in `src/server/auth/adapters/adapters.test.ts`.

## Wiring it

1. **Install the SDK** you want (`@auth0/nextjs-auth0` is the usual
   one) and add its settings to `src/server/env.ts`, with tests, the way
   `AUTH_SECRET` is done. Add them to `.env.example`.
2. **`getSession`.** Read the session with the SDK and return an
   `AuthSession`: `sub` as the user id, `sid` as the session id, the
   profile's name and email, and the expiry. Return null when there is
   no session. Verify the token before reading a claim from it.
3. **`credentialKind`.** Return `credentialKindFromAuth0(claims)`.
4. **`stepUp.methods`.** Return `['provider']` when the tenant has MFA
   turned on for the user, and `[]` otherwise.
5. **`stepUp.verify`.** For the proof `{ method: 'provider' }`, read the
   claims of the current token and return
   `stepUpEvidenceFromAuth0(claims)`, or `invalid_proof` when it is
   null. The app turns the evidence into a grant, and refuses evidence
   that is older than the window of the scope.
6. **`sessions.revokeOthers`** and **`users`.** Use the Management API.
7. **The prompt in the browser.** Write a `StepUpUi` (see
   `src/lib/auth/step-up-ui.ts`) that asks Auth0 for a token with
   `AUTH0_STEP_UP_REQUEST`, through a popup or a redirect, then calls
   `POST /api/v1/step-up/verify` with `{ scope, request, method: 'provider' }`.
   Register it in place of `StepUpProvider`.
8. **The browser client.** Write an `AuthClient`
   (`src/lib/auth/auth-client.ts`) whose `signIn` sends people to
   Auth0's login page, and change the export at the bottom of that file.
   The app's own sign-in form is then not used.
9. **Move the test.** In `adapters.test.ts`, replace
   `describeUnwiredAuthAdapter('auth0', ...)` with
   `describeAuthAdapter('auth0', ...)` and give it a harness that can
   make users and sessions in a test tenant. The adapter is done when
   that suite passes.

## Getting back into an account

Auth0 has its own screens for a forgotten password and a lost phone, so the app's
are off with it (`recovery` is null in the adapter). What the app adds is not
theirs to do: after a recovery nothing leaves the account for a day. **The app
has to be told of each one**, from a log stream, or money can leave a minute after it.
[What to call](recovery.md#with-another-provider).

## What does not change

The routes, the pages, the step-up guard, `step_up_grants`,
`user_roles` and the idempotency and audit code. They only know the
`AuthAdapter`.

Two things to decide on the way:

- **Roles.** They are in this app's `user_roles` table, keyed by the
  Auth0 `sub`. You can keep them there, or read them from a claim in
  `getSession` and drop the table.
- **The demo users.** The seed cannot create users in Auth0. Make them
  in the dashboard and give them roles with `setRoles`, or through the
  ops console.
