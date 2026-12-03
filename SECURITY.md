# Security

## Supported versions

Fixes land on the default branch, and only the latest version there is
supported. This is a starter: once you have cloned it, your copy is
yours to patch, so watch this repository's security advisories for
anything that applies to it.

## Reporting a problem

Report it privately, through the repository's private vulnerability
reporting: open the **Security** tab of the repository, then
**Report a vulnerability**. Please do not open a public issue, a pull
request or a discussion about it.

## What to include

- What an attacker can do, and what they need first: no account, a
  customer's session, a member of staff's session.
- The version or commit, and whether it is the code, the public demo or
  both.
- The smallest set of steps that shows it: the requests and the answers,
  with any secret or personal data taken out.
- What you expected to happen instead, and a fix if you have one in
  mind.

## What to expect

- An answer in the report's thread, saying whether the problem is
  confirmed and what happens next. One person looks after this
  repository, so allow some days.
- The report stays private until a fix is on the default branch. Then
  the advisory is published, with credit to you if you want it.
- If it is not taken as a vulnerability, the thread says why.

## The public demo

The demo runs in demo mode on purpose:

- The money, the market data and every provider are simulated. Nothing
  in it is worth anything.
- The five demo people sign in with public credentials, and their
  authenticator codes are shown on the page. Anyone can act as a
  customer, as a reviewer or as an admin. That is what the demo is for.
- Every visitor shares the same data. Every night the demo's data is
  emptied and built again, and everyone is signed out.

So signing in as a demo person, acting as staff in the demo, or seeing
another visitor's actions there is not a vulnerability. A way out of
those limits is: reading a server secret, reaching data that is not the
demo's, making the demo call a real provider, keeping something past
the nightly reset, or a flaw in the code that a real deployment with
demo mode off would share.

Please do not run load tests or automated scanners against the demo.

## How the app defends itself

[docs/security.md](docs/security.md) is the threat model: each threat,
the control that answers it, where it is in the code, and the gaps that
are known and not yet closed.
