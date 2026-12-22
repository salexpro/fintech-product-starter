# 0009: Step-up grants are kept on the server

Status: accepted

## Context

A session says who signed in, perhaps hours ago. Some actions need more
than that: a withdrawal, a new payout destination, a role change. For
those the person proves a second factor again, right before the action.
That is step-up.

The proof has to be remembered for a moment, between "verified" and the
request it unlocks. Where it is remembered decides how safe it is.

- **In a token the browser holds.** The common design. The browser gets
  a short-lived token with scopes and sends it along. The token can be
  copied, it cannot be taken back before it expires, and "use once" is
  not something a token can promise.
- **In the session.** A flag such as `mfaVerifiedAt`. It cannot say what
  the verification was for, so one check unlocks everything.
- **In the database.** A row per verification. The server can scope it,
  expire it, spend it and audit it.

## Decision

A verification becomes a **grant**: a row in `step_up_grants` for one
user, one session and one scope. The browser never holds it.

- **Scopes and windows are policy** (`src/domain/step-up/policy.ts`):

  | Scope                                                      | Window | Use  |
  | ---------------------------------------------------------- | ------ | ---- |
  | `withdrawal:create`                                        | 300 s  | Once |
  | `ops:transfer:resolve`, `ops:order:resolve`                | 300 s  | Once |
  | `passkey:add`                                              | 300 s  | Once |
  | `ops:approval:decide`                                      | 300 s  | Once |
  | `destination:add`, `api_key:create`, `api_key:rotate`      | 300 s  | Many |
  | `security:change`                                          | 600 s  | Many |
  | `ops:hold:release`, `ops:role:assign`, `ops:outbox:switch` | 600 s  | Many |
  | `ops:outbox:requeue`, `ops:recon:resolve`                  | 600 s  | Many |
  | `ops:travel-rule:approve`                                  | 600 s  | Many |

- **One guard reads grants**: `requireStepUp(scope)` in
  `src/server/auth/step-up-guard.ts`. `defineRoute` calls it for every
  route whose contract names a scope, and a test fails if anything else
  does.
- **A grant is tied to the session that verified.** Another session of
  the same user has to verify for itself.
- **A single-use grant is spent in the transaction of the write.** The
  row is locked and marked consumed next to the handler's own writes. If
  the write rolls back, the grant is not spent. Of several requests that
  race for one grant, one gets through.
- **The guard fails closed.** An error while reading the grant is a
  503, never a pass.
- **A missing grant is a 403** with the code `STEP_UP_REQUIRED` and the
  scope. The client verifies and sends the same request again.
- **A credential that cannot show a prompt gets a 400.** An API key can
  never answer a challenge, so it is told that plainly.
- **One proof, one grant.** The grant stores what the proof was, such
  as the time step of a TOTP code or the id of a passkey challenge,
  under a unique index. A code that was
  seen cannot be turned into a second grant.
- **A grant cannot be edited.** A trigger allows one change to a row:
  `consumed_at` set, once.
- **The browser keeps a note, not a credential.** A memory-only store
  remembers which scopes the person verified for, so the interface does
  not ask twice. Nothing depends on it. A wrong note costs one extra
  prompt.

### The kill switch is an environment variable

`STEP_UP_ENFORCEMENT=off` lets protected requests through without a
grant. It exists for one case: the second factor itself is broken, and
nobody can verify.

It could have been a row in `system_switches`, which an operator flips
without a deploy. It is an environment variable on purpose:

- A switch that turns step-up off cannot sit behind step-up. In the
  outage it is for, nobody could flip it.
- It must not be something the app can change for a signed-in user,
  however privileged. Changing an environment variable takes access to
  the deployment, which is a different set of people and leaves its own
  record.
- It is read from memory, so the guard does not depend on the database
  to learn whether it should depend on the database.

Every request it lets through writes an audit row at `critical`
severity, in the transaction of the write: who, which operation, which
scope. While it is off the server says so at boot and the ops console
shows a banner. A credential that cannot show a prompt is still
refused.

## Consequences

- Every protected write costs one indexed read, and one row lock when
  the grant is single use.
- A grant can be explained afterwards. The row says who verified, how,
  when and for what, and the audit log links it to the request.
- Signing out, or losing the session, ends the grants with it.
- Because one code gives one grant, two different protected actions in
  the same 30 seconds need two codes. The second one is told to wait for
  the next code.
- Expired grants are kept for a day and then purged by
  `purgeExpiredGrants`. The daily scheduled job, `/api/cron/daily`,
  calls it through `purgeExpiredRows` together with the other purges.
- The kill switch is slow to flip, by a deploy. That is the cost of
  keeping it out of reach.
