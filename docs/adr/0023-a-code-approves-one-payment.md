# 0023: A code approves one payment

Status: accepted

Date: 2026-12-26

## Context

A person who sends money proves a second factor first. The proof becomes a
grant on the server ([ADR 0009](0009-step-up-grants-on-the-server.md)). The
grant used to say who verified, in which session and for which scope, such
as "a withdrawal". It did not say which withdrawal. The dialog asked for a
code "to send a withdrawal", and the next one went through, whatever it
was. Releasing holds was wider still: one code opened every release for ten
minutes.

The rule for payments in the EU asks for more. Commission Delegated
Regulation (EU) 2018/389, Article 5, calls it dynamic linking. In its words:

> (a) the payer is made aware of the amount of the payment transaction and
> of the payee; (b) the authentication code generated is specific to the
> amount of the payment transaction and the payee agreed to by the payer
> when initiating the transaction; (c) the authentication code accepted by
> the payment service provider corresponds to the original specific amount
> of the payment transaction and to the identity of the payee agreed to by
> the payer; (d) any change to the amount or the payee results in the
> invalidation of the authentication code generated.

[On EUR-Lex](https://eur-lex.europa.eu/eli/reg_del/2018/389/oj), read at
[the Publications Office](http://publications.europa.eu/resource/celex/32018R0389).

It is a good rule for a product that is not bound by it. Whoever gets hold
of a session, or runs a script in it, cannot spend a code that was given
for something else.

## Decision

**A code is for one request.** That holds wherever money can leave, a payee
is added or somebody gets access: a withdrawal, an address, the release of
a hold, the resolve of a transfer or an order, a Travel Rule approval, a
change of roles, and the approval of another person's request.

- **The person sees it.** The dialog of a payment has what it does and how
  much as its title, "Send 5.00 ACUSD". Under it stands who gets it.
- **The request for a code carries the request it is for.** The server
  reads it with the contract of its own route, and refuses one that route
  would not take. The grant keeps a digest of all of it
  (`step_up_grants.request_digest`).
- **The guard works the digest out again** from what the handler is about
  to get. With another one there is no grant: the answer is the same 403 as
  without any code. The grant stays good for its own request.
- **With a passkey the digest is in the challenge**, after the random
  bytes. So what the device signs is for this amount and this payee, and
  its answer fits no other request.
- **It is spent by the request, in the transaction of the write.** It lasts
  five minutes, for releases, roles and Travel Rule approvals too.

Settings, keys, webhook endpoints and the switches of background work keep a
code for a short session of changes. They come in groups and move no money. A
code for a passkey is for the next one that is added: there is nothing to
name yet. [What a code covers](../step-up.md#what-a-code-for-one-request-covers)
has the details.

What we turned down:

- **A digest of the fields that matter**, the amount and the payee. A field
  a route gets later would be left out until somebody thought of it. The
  whole request is covered without anybody remembering.
- **A digest from the browser.** The server could not tell what it stands
  for, nor refuse a request nobody could send.
- **Keeping the request itself with the grant.** It would put names and
  addresses into one more table. A digest answers the only question asked.
- **A draft the code then confirms.** Every guarded route would need a
  second step and a way to clean up drafts nobody finished.
- **A code worked out from the amount.** The usual authenticator apps
  cannot do it. It takes an app of one's own.
- **One code for a reviewer's round of releases.** It is quicker, and it
  is what made releasing easier than it should be.

## Consequences

- A person who changes the amount gives a new code. One whose request
  failed does not: the same request goes through on the same code for five
  minutes, also under the same `Idempotency-Key`.
- A member of staff gives a code for each release, each role change and
  each resolve. An authenticator app shows a new one every 30 seconds, and a
  person has ten tries in ten minutes, right ones included. A passkey is
  quicker and has the same limit.
- A scope of this kind guards one route, and that route takes no query.
  Tests keep it so.
- A deploy asks some people once more. A grant of the version before names
  no request and lets nothing through where one is needed. A page loaded
  before the deploy is told to load again. When a contract changes, a code
  given under the old one no longer fits.
- The column has no constraint that asks for a digest, since the version
  before still writes rows while a deploy migrates. A later migration can
  add one.

What it does not do:

- **It does not prove what the person saw.** A page that somebody else
  controls can show one payment and ask for a code for another. Neither an
  authenticator app nor the passkey window of a browser shows the amount.
  Closing that takes a second screen that does.
- **The six digits are not special to the payment.** The app shows the same
  ones whatever they are for. Until the server has made a grant of them,
  they fit any request, so a code read out to a stranger can still be used,
  by somebody who has the session too. The answer of a passkey fits one
  request only.
- **It does not make a product compliant.** The regulation asks for more
  than this article. Article 4 allows five wrong tries in a row before a
  block, for one, and here it is ten in ten minutes.
- With step-up switched off (`STEP_UP_ENFORCEMENT=off`) nothing is asked
  for, and an audit row says so each time.
