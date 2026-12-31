# 0014: API keys for the business's other systems

Status: accepted

Date: 2026-12-19

## Context

Other systems of the same business need to read what happened to the
money: an accounting system books settled transfers, a data pipeline
copies them, a support tool looks one up. They are programs, not
people. Sign-in, sessions and step-up
([ADR 0008](0008-auth-behind-an-adapter.md),
[ADR 0009](0009-step-up-grants-on-the-server.md)) are built for people
and do not fit a program that runs at night.

What such a credential must not do is as important as what it does. A
key that leaks must open as little as possible, must stop at once when
someone revokes it, and must never open a route a person uses. A
database that leaks must not hand over working keys.

## Decision

- **An opaque bearer key.** The text is `ak_`, a prefix of twelve
  letters and digits, `_`, and 32 random bytes in base64url. It is sent
  as `Authorization: Bearer <key>` and read from that header only: no
  cookie, no query string. The `ak_` start lets a secret scanner know
  one.
- **Kept as a hash.** The app stores SHA-256 of the secret, never the
  secret, and shows the secret once, in the answer that made it. With
  32 random bytes there is nothing to guess, so a slow password hash
  would only slow every request down. The prefix finds the row, and the
  hashes are compared in constant time. An unknown prefix is compared
  against a fixed hash, so it takes as long as a wrong secret, and
  every refusal reads the same: 401 `UNAUTHENTICATED`.
- **Separate routes.** Only the partner API, under `/api/partner`,
  takes a key, and it takes nothing else. `defineRoute` checks this
  when a contract is defined: a route under that path must say
  `auth: 'api_key'` and name the scope it needs, no other route may,
  and such a route must be a `GET`. A key sent to a customer or ops
  route is not read there, and the ops routes refuse any credential
  that is not a person's session.
- **Scopes, and read only.** Two scopes, `transfers:read` and
  `events:read`. A transfer is read in the view its customer sees
  ([integrations.md](../integrations.md#the-partner-api)), so no
  compliance fact can leak through a key.
- **A life, a rotation and a revocation.** A key expires after 30, 90
  or 365 days, or never. A rotation makes a new secret and keeps the
  old one working for an overlap the admin picks from a list: none, one
  hour or 24 hours. A key has two secrets at most. Revoking takes
  effect on the next request and asks for no second factor, so stopping
  a leak never waits on one.
- **Who and how.** Only the admin role holds `ops:integrations:manage`.
  Making and rotating a key ask for a fresh code (`api_key:create`,
  `api_key:rotate`). Each act is audited with the key's prefix, never
  its secret.
- **A secret shown once, also on a retry.** A route that makes a secret
  returns it in a field `defineRoute` adds to the first answer only. The
  idempotency record stores null in its place, so a replay of the same
  request does not show the secret again.
- **Rate limited per key**, at 120 requests a minute for each route.
  The time a key was last used is written at most once a minute, in a
  table of its own, so a busy key does not change the key's row version
  and turn the page an admin is looking at stale.

## Alternatives

- **OAuth client credentials.** A token endpoint, short-lived tokens
  and a token store: more parts to run and to get wrong, for a handful
  of the business's own systems. It fits better once partners outside
  the business get access, and can sit behind the same route check.
- **Signed requests** (an HMAC of each request with a shared secret).
  They resist replay and need no bearer token in transit, but every
  client has to sign correctly, and TLS already protects the request.
  The secret would also have to be stored whole.
- **Keys stored encrypted**, so the console could show them again. A
  leak of the database and the key that opens it would then hand over
  every working key.
- **A slow password hash** such as bcrypt or argon2. It protects a
  secret a person chose, which this is not, and costs time on every
  request.

## Consequences

- A key that leaks works from anywhere until it is revoked or expires.
  There is no list of allowed addresses and no mutual TLS.
- A key outlives the admin who made it. Nothing revokes or flags it when
  that admin loses the role or leaves: the console shows who made each
  key, and a person has to revoke the ones that should go.
- A key reads every customer's transfers. There are no tenants, and
  keys for customers or outside partners would need an owner on every
  record a key reads.
- A rotation needs the other system to take the new secret within the
  overlap, or a gap follows.
- A read by a key is not written to the audit log. The log of the
  platform has the request id of each request.
- The partner API cannot write. A route that writes would need
  idempotency per key, a scope per action and a key as an actor in
  every audit row it causes.
