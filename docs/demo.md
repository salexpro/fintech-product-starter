# Demo mode

Demo mode turns a deployment into the public demo: simulated money and
market data, seven made-up people a visitor can be with one click, and a
database that starts fresh every night. It is one setting, `DEMO_MODE`,
and it is off unless you turn it on.

This page goes from the setting to the people, the demo page, the world
and its nightly reset, the guard rails that keep one visitor from
spoiling the demo for the next, and the tests.

Everything that exists only for the demo asks one function,
`demoMode()` in `src/server/demo/mode.ts`, and does nothing when it is
off: a demo route answers 404, a demo script refuses, and the banner
renders nothing. `GET /api/version` says whether a deployment is the
demo, in its `demo` field.

While demo mode is on, every page but the landing page starts with one
line: "Simulated money and market data. Resets nightly." It sits above
the page's own header, is in the HTML from the first paint, and cannot
be dismissed (`src/components/demo/DemoBanner.tsx`). In the app and the
console, `/app` and `/ops`, the line ends with a link to `/demo`,
"Switch person", where the visitor picks someone else to go on as.
Other pages, `/demo` among them, leave the link out. The landing page
is about the starter and shows no money to act on, so it has no line.
While a visitor is on [the tour](#the-tour), its bar takes the place of
the line.

## The setting

`DEMO_MODE` is `on` or `off`, and `off` when unset. Any other value
stops the boot.

Set it for the build as well as for the running app. Static pages, such
as the landing page, are prerendered with their demo parts or without
them, so a build made with demo mode off serves the landing page
without its way into the demo and without its author.

## What it needs

The demo is open to anyone, so it runs on simulated providers and the
demo people only. With demo mode on:

- Every provider setting is `mock`, the default: `KYC_PROVIDER`,
  `KYB_PROVIDER`, `TRAVEL_RULE_PROVIDER`,
  `SCREENING_PROVIDER`, `RAILS_PROVIDER`, `CUSTODY_PROVIDER`,
  `ISSUER_PROVIDER`, `BROKER_PROVIDER`, `MARKET_DATA_PROVIDER`,
  `STATEMENTS_PROVIDER` and `ALERTS_PROVIDER`. An alert of the demo stays
  on its page. `HEARTBEAT_URL` can be set: the call says nothing but that
  the demo is alive.
- `AUTH_PROVIDER` is `better-auth`, the default.
- `AUTH_SIGN_UP_ENABLED` is `false`, the default.
- `LEDGER_STORE` is `postgres`, the default. TigerBeetle has no sign-in
  of its own and takes few clients, and the demo is public and runs as
  many short-lived functions.
- `DATABASE_URL` is set, to the demo's own database. Demo mode never
  falls back to the local database, in development either.
- `CRON_SECRET` is set: background work and the nightly reset need it.
- `AUTH_SECRET` is set, to a value of its own and not the public
  development one, in every environment: on a deployment, the
  deployment's setting, and for a database on this machine, a new
  random one. It encrypts the demo people's authenticator secrets, so
  the app reads them only with the `AUTH_SECRET` they were written
  with. A deployment's own never leaves it: its database is set up and
  reset by its route.

In production the demo also needs what any deployment with a database
needs: `NEXT_PUBLIC_SITE_URL`, the one address sign-in accepts requests
from.

## When it refuses to start

`validateEnv` in `src/server/env.ts` checks the list above at boot
(`demoModeProblems`). When a setting is wrong, the app stops before it
serves a request and says which settings to change, all of them at
once and never with their values:

```text
Refusing to start in demo mode: AUTH_SIGN_UP_ENABLED is on. Turn it off: visitors use the demo people. CRON_SECRET is not set. Set one: background work and the nightly reset need it.
```

`pnpm demo:seed` and `pnpm demo:reset` make the same check before they
touch the database.

## The personas

The seven demo people are plain data in `src/domain/demo/personas.ts`:
who they are, their roles, and what a visitor finds as each of them.
That file is safe to show in the browser. Their password and
authenticator secrets are public on purpose and still stay on the
server, in `src/server/demo/credentials.ts`. A build fails if a client
component imports that file, ESLint refuses the import from `src/lib`
and `src/domain`, and a test checks that no module that runs in the
browser reaches `src/server` at all.

Outside demo mode the personas are for local development only.
`pnpm db:seed` adds them only to a database on this machine
(`localhost`, `127.0.0.1` or `::1`, read from `DATABASE_URL`), and
writes the reference data alone anywhere else. `pnpm persona:fund` runs
only against such a database (`src/server/demo/where-people-go.ts`).
The rule reads where the database is, not `NODE_ENV`, so a laptop in
development pointed at a real database is refused too. In demo mode
`pnpm db:seed` does not run at all, since a demo database is set up by
a first build, which has the checks below, and `pnpm persona:fund` runs
only on a database that is the demo's and holds nobody the demo did not
make.

## The demo database

The first build sets up the demo's database: the reference data, the
seven personas, the world, and the row in `demo_meta` that makes it the
demo's. A deployment makes it through its reset route (see the reset,
below), and a database on this machine through `pnpm demo:seed`. Both
run in demo mode only, and are safe to run again.

A database becomes the demo's only while it holds nobody but the
personas, because a demo database is emptied every night.
`markDemoDatabase` checks `auth_user`, `customers` and `user_roles`
(`othersInDatabase`), since with a hosted identity provider the users
live elsewhere and only the last two know them. It locks the three
tables against writes from the check to the end of its transaction, and
refuses with `OtherPeopleInDatabaseError`, naming the tables.
The first build makes the same check before it writes anything. Once
marked, a database keeps its row, and the demo world adds its own
people after the mark. So every reset, and every run of
`pnpm demo:seed`, also checks that the three tables hold only the
people the demo makes, known by the namespace of their ids
(`src/server/demo/strangers.ts`): the personas (`persona_` and words),
the made-up customers of the world (`world_` and words) and the
visitors who started as new customers (`visitor_` and 16 hex digits).
No id the identity library makes can fall in them, and a persona
renamed later still counts. A database that holds anyone else is left
as it is, with `StrangersInDatabaseError` naming the tables, under the
same lock. The demo's sign-in and its new customers refuse it too, with
the reset's answer, so nobody is signed in or added there, and
`pnpm persona:fund` checks it under the lock and funds in the same
transaction.
A former demo database reused for a product is never emptied by a stray
`DEMO_MODE=on`.

`demo_meta` holds one row at most: the `epoch`, 1 when the database is
set up and one more after each reset, `seeded_at`, and `reset_at`,
empty until the first reset. `pnpm db:seed` never writes it. The
helpers are in `src/server/demo/meta.ts`.

**The rule:** destructive demo work, such as the nightly reset, runs
only when demo mode is on, the database has its `demo_meta` row, and it
holds only the demo's people, all checked in the transaction that does
the work. No one of them alone is enough. A setting can be copied to the wrong deployment, and the
row is written only on purpose, by a first build in demo mode on a
database that holds nobody but the personas.

## The demo page

`/demo` is the way in. It opens with "A three-minute tour" and the one
primary button of the page, "Start the tour", next to the four steps in a
line or two each. The tour comes first because it is the one path a first
visit can follow from end to end. Who built the starter comes right after.

Then come the seven personas in two groups, customers and staff. Each has a
line on what they are good for and one button, "Continue as Jordan". One
button signs the visitor in as that person and opens their home: `/app`
for a customer, `/ops` for staff. Two more cards make a customer of the
visitor's own: "Start as a new customer" opens at onboarding, and "Start
as a business" opens at `/app/business` and applies for a company. A
browser that switches person cannot return to its own customer, so Dana
Ortiz shows what comes after an approval. The page says that every
visitor uses the same people, whose moves a visitor may see.

Sam shows what a customer sees before onboarding, and Casey Wells what one
sees whose account staff have frozen ([below](#the-frozen-account)). The demo
keeps the personas as it set them up, so going through onboarding and setting
up an authenticator app are tried as a new customer.

Someone already signed in is told who they are, and can carry on or pick
somebody else. A visitor whose tour is under way finds "Carry on with the
tour" where its start was. The page is in the demo's build alone, answers
404 outside demo mode, and is not indexed. The landing page leads with
"Try the demo" in demo mode, and is as before without it.

### The tour

The tour follows one payment of the visitor's own. A bar at the top of
the app and the console goes along. It says which step this is, who the
visitor is now and what to press, and has the way on as a button. The
button signs the visitor in as the next person where that is needed, and
opens the page of their own payment, never a list:

1. Jordan sends 25.00 ACUSD to the Watched wallet (`/app/withdraw`). The
   window that asks for a code offers it. A check stops the payment, and
   Jordan reads no more than that it is in review.
2. Riley releases its hold, with Riley's code (`/ops/holds/[id]`).
3. The payment's Travel Rule record says what was sent to the exchange
   that holds the address, and its answer (`/ops/travel-rule/[id]`).
4. The payment's page shows its postings: the money set aside, then gone
   once the mock chain confirms the send (`/ops/transfers/[id]`).

The bar says when a step is done. After the last one it says so for the
whole, "That was one payment: stopped, decided, sent and booked.", and has
two ways on: what else needs attention in the console, and back to the
landing page.

How it works:

- **Which tour.** The start leaves a mark in a cookie, `acme.demo_tour`:
  when it was, by the server's clock, and the furthest step the visitor
  has opened (`src/lib/demo/tour-mark.ts`). So the tour survives a reload
  and is on in every tab. "Leave the tour" ends it in all of them, and on
  the pages the Back button shows again. It is over after a day at the
  latest, and at the nightly reset, which takes the payment with it.
- **Whose payment.** The bar follows the first payment this browser has
  made since the start that a check stopped (`src/server/demo/tour.ts`).
  The browser's journey says which are its own
  ([Each tour belongs to its browser](#each-tour-belongs-to-its-browser)),
  and only the server can sign one. A mark somebody makes up shows them
  nothing of another visitor.
- **Which step.** `tourNow` in `src/domain/demo/tour.ts` is a pure
  function of the states of the payment's records, the person and the
  page. It knows more than the straight way: a payment that nothing
  stopped, one from 100.00 on, which Morgan has to agree to, one that
  Riley refuses, one that comes back, a visitor on another page or as
  another person, and work that somebody has paused. Each has its words and
  a way on. A test goes through every state the payment's records can be
  in, with every person, page and pause. The bar always has a button that
  leads somewhere else, or names something this person can press on this
  page, or waits for something that comes within half a minute, or has its
  two ways out.
- **When Jordan cannot send.** The bar asks for a payment only when it can
  be made. Another visitor may have spent the money since this one signed
  in. The bar then says so, and its button signs in as Jordan again, which
  [adds some](#when-a-balance-runs-low). And one browser can send only so
  much in a day: five payments of 2,000.00 use it up. The tour is then over
  in that browser until the demo starts fresh. The server works both out from
  the same room the form is held to (`obstacle` in its answer).
- **When the wait is a long one.** Each step waits for half a minute at most.
  While somebody has paused the work, and when a payment has not moved for
  two minutes, the bar says so and offers its two ways out, so nobody has to
  sit there. It goes on by itself if they stay. The server reads the
  emergency stop, and the pause of the one kind of event that moves the
  payment on from where it is.
- **When it asks.** The server renders the bar with the page
  (`src/app/@tour`), so nothing moves when it shows. From then on it asks
  `GET /api/demo/tour`: when this tab has written something, on another
  page, back from another tab, and every two seconds while background
  work moves the payment, less often the longer that takes.
- **What it says.** Every word is in `src/components/demo/tour/words.ts`,
  with what to press in bold, by the name it has on the screen. When a
  step opens, the page scrolls to the first thing to press if it is out
  of sight, and a ring marks it (`target.ts`). A browser test reads the
  bar and presses what is in bold, so it fails when a screen renames a
  button.

### After the tour

The page lists nothing else to try. What is worth a look:

- Morgan opens the day with two breaks, where the bank and the ledger
  differ (`/ops/reconciliation`). They are the world's, so another
  visitor may have settled them already.
- From 100.00 on, two people decide. Jordan sends 100.00 ACUSD, Riley
  asks to release its hold and Morgan approves it, and the visitor plays
  all three. The tour leads this way too, for a visitor who types that
  much. The amount is a constant of the demo
  (`src/domain/demo/second-approval.ts`), and `SECOND_APPROVAL_FROM` is
  not read there.
- Morgan opens the webhook endpoint the demo starts with, and the
  delivery of the tour's payment: the signed `transfer.settled`, what
  the sink inside the demo received, and "Signature checked"
  (`/ops/integrations`, and [below](#webhooks-go-to-a-sink-inside-the-app)).
  The list shows each delivery's amount and time, since other
  visitors' deliveries are in it too.

### When a balance runs low

Every visitor is the same Jordan, so one of them can spend what the next
one came for. Signing in as Jordan adds what is missing first:

| Person | When there is less to spend than | Up to       |
| ------ | -------------------------------- | ----------- |
| Jordan | 200.00 ACUSD                     | 2,000 ACUSD |
| Jordan | $200.00                          | $1,000.00   |
| Dana   | $500.00                          | $2,400.00   |

So whoever signs in has enough for the tour: 2,000 ACUSD is eighty of them,
and 200 is eight. Nothing is added while a visitor is signed in, and
another one can turn it all into dollars at once. The bar of the tour then
has the visitor [sign in again](#the-tour). Sam gets nothing, and shows a
customer before the identity check. The amounts are in
`src/domain/demo/top-up.ts`.

The money comes in through the ledger (`src/server/demo/top-up.ts`). A
journal of the demo's own kind, `demo.topped_up`, books what a deposit and
a conversion would once both are over: the dollars are at the bank, and
those behind the new ACUSD in the reserve. An audit row by the system says
so, in the same transaction. Two visitors who arrive at the same moment
take turns, and the second finds enough. A top-up that fails keeps nobody
out: it is logged as `demo.top_up.failed`. The mock bank has no line for
the journal. Reconciliation counts such a movement as on its way for three
days, and the nightly reset comes before that.

`pnpm persona:fund` gives a persona money by hand.

### Signing in as a persona

`POST /api/demo/sign-in` (`signInAsPersona`) takes `{ "persona":
"jordan" }` and nothing else: any other field is refused, credentials
included. It checks no password and asks for no second factor: the
demo's own instance of Better Auth has a server-only endpoint
(`src/server/auth/better-auth/demo-sessions.ts`) that makes the
persona's session through the library's internal adapter and sets the
signed cookie with the library's own helper, as its sign-in does. So
the session is the one the form would give, nothing else in the app can
tell, and picking a persona spends no password hash. The library never
serves that endpoint over HTTP, and it answers for a persona in demo
mode only.

The new session is made first. The session the visitor had ends only
once it exists, so a refusal leaves them signed in as they were. It ends
five seconds after the answer, so that what the page before still asks is
answered too. Every
sign-in makes a session of its own: two visitors who pick Jordan are
two sessions, and one signing out leaves the other signed in.

The demo signs in through an instance of Better Auth of its own, the
same as the app's but with that endpoint, and without the plugin that
copies cookies into Next.js's store. The route sends the new session's
cookie and the browser's journey
([Each tour belongs to its browser](#each-tour-belongs-to-its-browser)),
and a refusal sends no cookie at all.

When signing in as a persona does not work, the refusal says why:

| Answer                         | When                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| 409 `DEMO_PERSONA_UNAVAILABLE` | The persona is not as the demo set them up, until it starts fresh |
| 409 `DEMO_DATABASE_NOT_MARKED` | The database holds people the demo did not make                   |
| 503 `SERVICE_UNAVAILABLE`      | The personas are not there, for a moment during the reset         |

The `DEMO_PERSONA_UNAVAILABLE` refusal is logged as the event
`demo.persona.unavailable`, with the reason. The 503 is not: it is the
reset at work, not a person the demo cannot sign in as. A persona whose
stored authenticator is not the one the demo gave them under this
deployment's key, as right after `AUTH_SECRET` was replaced, is refused
too: the code the demo shows would not pass step-up. A reset through
the route writes it again.

### Signing in with a password in demo mode

Nobody in the demo signs in with a password. The demo people are
picked on `/demo`, which signs them in on the server, and a visitor who
started as a new customer never sees theirs. So in demo mode
`POST /api/auth/sign-in/email` and `POST /api/auth/two-factor/enable`
are not served over HTTP, and neither are the two of sign-in with a
passkey (`DEMO_CLOSED_ENDPOINTS` in
`src/server/auth/better-auth/served-endpoints.ts`), and the sign-in
page shows only the way to `/demo`. A password check costs a hash,
even for an address nobody has, so a served form would let anyone
spend the hosting allowance one check at a time, and would lead to a
demo person's second factor with their public password. A new customer
starts an authenticator app through the demo's own route, and confirms
it with a code as anyone would.

Better Auth's lockout of a second factor is off in demo mode too
(`secondFactorLockout` in `src/server/auth/better-auth/auth.ts`), for
everyone, since the library cannot exempt one user. The personas'
secrets are public, so the lock protects nothing for them, and nobody
reaches a second factor with a password over HTTP in the demo. With
demo mode off the form and the lockout are as before.

### The demo authenticator

Everything that asks a demo person for a code is a dialog, and the dialog
offers the code itself, under its field: the six digits, the seconds left
and "Use this code", which puts the code in the field and moves the focus
to Verify. A line says that a real product would ask your own
authenticator app. It is inside the dialog, so it can be read, pressed and
reached by keyboard, and what it did is said in a polite live region
there. It is nowhere else on the page. The UI kit's `StepUpDialog` takes
it as `codeHelp`, and `src/components/demo/DemoCodeHelp.tsx` is what the
demo gives it.

The dialog reads `GET /api/demo/authenticator` (`getDemoAuthenticator`),
which answers with the code and how long it lasts, never the secret, and
only for the person signed in. Sam, a new customer and anyone else get
404, and no offer. It asks again when the code runs out, and is gone on a
404 or a 401. On a 429 it says so and asks again after the wait.

A code works once in each session. For a demo person in demo mode, the
grant keeps the code it came from per session, not per person, so one
visitor, or a script, cannot spend the codes of every other visitor as
that person.

### Starting as a new customer

`POST /api/demo/visitors` (`startDemoVisitor`) makes a customer with a
made-up name, such as "Visitor 4821", an address under `example.org`,
the customer role and no verified identity or authenticator, and signs
the visitor in as them at `/app/onboarding`.

The visitor's password is worked out on the server from their id with
the app's secret. It is never stored, only Better Auth's hash of it, and
never sent. Nobody types it: the server signs the visitor in with it,
and gives it again when they set up an authenticator app. Changing the
secret changes it, which signs every visitor out, as it signs out
everyone else.

Two caps, in `src/domain/demo/visitors.ts`: one address can start 5 a
day (`DEMO_VISITOR_LIMIT`), and the demo takes 500 a day
(`DEMO_VISITORS_FULL`). A day is a UTC day. An address is counted by
`clientAddressKey`: an IPv6 address by its first 64 bits, so one host
moving inside its block is one address. The counts are kept in the
rate limit table under `demo.visitors:`, and a refused request counts
for nothing. The password is hashed before the transaction that counts and
makes the customer, since a hash takes longer than all the rest. So nobody
holds a connection meanwhile. A cap that is used up is seen before that, and
costs no hash. The demo's total is counted last, so the row every visitor
waits on is held for a moment only. The visitors go at the nightly reset.
The counts do not, so the caps hold across it.

New customers start only in the demo's own database: until its
`demo_meta` row exists, the route answers 503, the demo is being set
up. A visitor in a database that is not marked yet would stop the first
build from marking it, and every reset after.

A visitor sets up an authenticator app on the Security page as anyone
would, except that the page skips the password, which they never saw.
It calls `POST /api/demo/authenticator/setup`
(`startDemoAuthenticatorSetup`), which gives Better Auth the password
through its own server API and answers with the QR address and the key.
The visitor adds the key to their own app and confirms it with a code. They
get ten backup codes then, once, and can make new ones on the same page.
There is nowhere to use one, since nobody signs in to the demo with a
password: the ways back into an account answer 404 there
([recovery](auth/recovery.md#in-the-demo)). They can pass step-up now, and
withdraw. A demo person is refused there
with `DEMO_PERSON_FIXED`, and their Security page says to start as a
new customer.

With an authenticator app confirmed, the visitor can add a passkey on
the same page, held by their own device, and use it in place of a code
where the app asks for one. The page says that the demo forgets the
passkey at the nightly reset and the device does not, so the visitor
should delete it there. No persona has one, and the demo seeds none: a
passkey nobody holds would be a false record.

Morgan, the ops admin, can give a new customer a staff role in
`/ops/users`. Auditor is given at once. Reviewer and Admin can act, so
Morgan only asks for them, and the role is there once someone else, such
as Riley, approves it at `/ops/approvals`. That is left on purpose: it
shows roles working, and the nightly reset removes the visitor and the
role.

### The routes

| Route                                | Who may call it                         | Rate limit                                              |
| ------------------------------------ | --------------------------------------- | ------------------------------------------------------- |
| `POST /api/demo/sign-in`             | Anyone                                  | 20 a minute per address                                 |
| `POST /api/demo/visitors`            | Anyone                                  | 10 a minute per address, and the caps                   |
| `GET /api/demo/authenticator`        | A demo person with an authenticator app | 300 a minute per session                                |
| `GET /api/demo/tour`                 | Anyone signed in                        | 300 a minute per session                                |
| `POST /api/demo/authenticator/setup` | A visitor who started as a new customer | 10 in 10 minutes per session, 5 in all per new customer |

The writes count against the demo's write budget as well (see the
guard rails below). The tour signs a visitor in twice, and an office shares
one address, which is why one address may do it 20 times a minute.

Each one is wrapped by `demoOnly` (`src/server/demo/route-guard.ts`).
Outside demo mode it answers 404 before anything else: no session is
read, nothing is counted, and the body is not looked at. In demo mode
it refuses a write a browser sent from another site, by
`Sec-Fetch-Site`, or by `Origin` when there is no `Sec-Fetch-Site`: a
sibling subdomain and an opaque `Origin: null` are refused too. A
request with neither header, as a script sends, has no cookie to abuse
and goes through.

### After the nightly reset

In demo mode a page that would send a signed-out visitor to `/sign-in`
sends them to `/demo` instead: the proxy, the layouts of the app and
the console, and signing out. The proxy, which sees a visitor with no
cookie, keeps the whole path they were going to. The layouts, which see
a cookie whose session the reset ended, do not know the path, and keep
their area's home, `/app` or `/ops`. The page then says in one line
that the demo starts fresh every night, which is how a session the
reset ended arrives there. Picking someone
takes them back where they were going when that person can see it, and
home otherwise. `/sign-in` still works for anyone who types it.

### Full-screen pages and the banner

A page frame that fills the screen uses `min-h-frame` instead of
`min-h-dvh`: the sign-in layout, the demo layout, the app shell and the
full-page notices. With the banner above it, the frame takes the height
the banner leaves, however many lines it wraps to. Without the banner it
is the height of the screen, as before.

### Shared personas

Every visitor who picks Jordan is the same Jordan. So:

- What one visitor does as Jordan, every visitor as Jordan sees. What
  makes Jordan who they are, their roles, their sign-in, their identity
  checks and the addresses the demo gave them, the demo keeps as it is
  (see the guard rails below).
- Each visitor still has a session of their own. The limits count per
  session, and so does a used step-up code.
- Riley and Morgan are shared the same way, but a visitor's tour is
  not. A hold, transfer, order, conversion, or identity or business
  application a visitor made can be worked as staff only from the browser that made
  it ([Each tour belongs to its browser](#each-tour-belongs-to-its-browser)).

### The frozen account

The account of Casey Wells is the one that is frozen when the demo starts
fresh. Somebody else got in, saved an address of their own and sent 350.00
ACUSD to it. Casey called, and Riley Chen froze the account while a second
send, of 480.00 ACUSD, was on its way. That one stopped, and is parked.

It is there to be tried, from both sides:

- **As Casey.** Everything is there to look at, every form is closed, and one
  line over every page says that the account is paused, and not why.
- **As Morgan.** Under `/ops/customers`, the filter "Frozen" has it. The page
  tells the story: the address and the day it was added, the send that is
  gone, the one that stopped. Morgan can ask to let the account go on.
- **As Riley.** Approve the request, or freeze the account again.

Like every record of the world, it is as the last visitor left it, until the
nightly reset. A freeze and its end sign everybody out who is in as Casey, and
the demo page is where they arrive. No other shared person can be frozen. A
new customer can, from the browser that started them.

### Where it lives

| File                                           | What it does                                                |
| ---------------------------------------------- | ----------------------------------------------------------- |
| `src/app/(demo)/demo/page.demo.tsx`            | The page                                                    |
| `src/components/demo/`                         | Its buttons, the line at the top, the dialog's help         |
| `src/components/demo/tour/`                    | The tour's bar, its words and what it points at             |
| `src/app/@tour/`                               | Where the bar is in the page                                |
| `src/domain/demo/tour.ts`                      | The steps, and what comes next at each                      |
| `src/server/demo/tour.ts`                      | Whether a tour is on in this browser, and its payment       |
| `src/app/api/demo/`                            | The five routes                                             |
| `src/server/http/contracts/demo.ts`            | Their contracts                                             |
| `src/server/demo/sign-in.ts`                   | Signing in through Better Auth's server API                 |
| `src/server/auth/better-auth/demo-sessions.ts` | The server-only endpoint that makes a persona's session     |
| `src/server/demo/authenticator.ts`             | The code of a persona's app                                 |
| `src/domain/demo/top-up.ts`                    | Who is filled up, from what and to what, and the journal    |
| `src/server/demo/top-up.ts`                    | Filling them up, once, when they sign in                    |
| `src/server/demo/visitor.ts`                   | A new customer, within the caps, and their password         |
| `src/server/demo/step-up.ts`                   | A persona's used codes, per session                         |
| `src/server/demo/journeys.ts`                  | The browser's journey: its cookie, and the records it made  |
| `src/server/demo/route-guard.ts`               | 404 outside demo mode, and the same-site check              |
| `src/server/demo/webhook-sink.ts`              | Where every webhook goes in demo mode, and what it received |
| `src/domain/demo/visitors.ts`                  | The caps and the refusal codes                              |
| `packages/ui/StepUpDialog`                     | The dialog, with `codeHelp` under its field                 |

## The demo world and its reset

Every night the demo database is emptied and the same world is built
again, as of that moment, so the demo always looks recent and nothing a
visitor did lasts longer than a day. The world is in
`src/server/demo/world`, the reset in `src/server/demo/reset.ts`, and
what to do when a reset fails in
[the runbook](runbooks/demo-reset.md).

### Who is there

- **Jordan Lee** has a verified identity, an authenticator, the two
  linked bank accounts every demo customer has, and two saved addresses:
  "Demo wallet", which is Jordan's own, and "Watched wallet", an account
  at Harbor Demo Exchange, which screening holds a send to.
  There are about $7,700 to spend, 2,000 ACUSD, 6 ACME, 13 ORBT and
  9 NOVA. The dollars follow the prices the orders filled at, so they
  differ a little from one night to the next. Most of it comes from
  [the three months before](#the-three-months-before). The last evening:
  - deposits of $3,000.00 and $800.00, completed;
  - a deposit of $250.13 the bank sent back before it arrived. It never
    showed as completed, and never counted in the balance;
  - limit buys of 2 ACME and 10 ORBT at the top of their price band,
    which every price the market reaches meets, both filled;
  - a limit buy of 4 NOVA below any price the market reaches, open
    until it expires a day after it was placed. The platform starts the
    reset at any point in its hour, so in the last hour or so before a
    reset this order may already show as expired;
  - $2,000.00 converted to 2,000 ACUSD, confirmed: enough for 80 tours
    of 25.00;
  - a withdrawal of $150.00 to savings, completed;
  - a withdrawal of $90.17 to checking, which the bank was down for on
    every try. It is parked for a person, and Jordan sees it as
    processing, with the amount locked.
- **Sam Patel** has a customer record and nothing else: no verified
  identity, no authenticator, no money.
- **Dana Ortiz** is the applicant of Example Bakery, a business that was
  approved, with an authenticator and the same two addresses. The
  business has $2,400.00, from one deposit that settled. Its record is
  written by the seed (`src/server/business/seed.ts`).
- **Casey Wells** has an authenticator, the same two addresses and the one a
  stranger added, about $700, 550 ACUSD and 2 ACME. Of the ACUSD, 480.00 are
  set aside for the send that stopped. The account is frozen
  ([the frozen account](#the-frozen-account)).
- **Riley Chen, Morgan Diaz and Avery Kim** have their roles and
  authenticators, and no customer records.
- **Eight made-up customers** give the ops console its work. They have no
  password and no authenticator, so nobody can sign in as them.

### The three months before

The accounts have a past of thirteen weeks before the last days, so there
is something to scroll through and to draw a chart of. It is a story as
data, in `src/server/demo/world/past.ts`:

- **Jordan Lee** puts a part of the pay here every second Friday,
  $1,980.40 and, after a raise, $2,061.85. Out of it go $1,120.00 of rent
  a month, bills, some savings, and once $1,740.30 for a trip. Jordan
  buys and sells all three shares. One limit order ran out, and one was
  cancelled. Twice dollars were turned into ACUSD, most of them sent to
  "Demo wallet" and the rest turned back. The bank sent one deposit back,
  of $412.13, and the money came from the other account the day after. In
  two of the weeks nothing happened.
- **Elena Ruiz** has three deposits, two withdrawals, orders for ORBT and
  NOVA, and dollars turned into ACUSD and some of them back.
- **Ines Moreau** has two deposits, three withdrawals and 2 ACME.
- **Dana Ortiz** has the one deposit of the bakery, **Casey Wells** two
  deposits, dollars turned into ACUSD, 2 ACME and a withdrawal, and **Tomas
  Varga, Kofi Mensah and Mara Lind** the money that their part in the last
  days needs.

The dates move with the reset. They count back from the last Friday
before the last days, so a payday is a Friday whatever day the reset runs
on, and the first record is about a hundred days old. People act by day
in Europe and in the Americas, off the full minute, and less on weekends.
An order has the price of its moment in the simulated market, and no
price is written down. A test makes sure that there is money for every
act at any price the market can reach.

Nothing in it waits for anybody. Every transfer, order and conversion has
ended, and a test runs background work, the clean-up and the alerts
through the next day: they leave all of it alone.

### What waits in the ops console

| Queue                     | Waiting | What it is                                                                                                                                                                                                                                           |
| ------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity reviews          | 1       | Noor Haddad's application, which the check sent to a reviewer                                                                                                                                                                                        |
| Business reviews          | 1       | Mila Brandt's application for Example Freight, whose details differ from the register                                                                                                                                                                |
| Holds                     | 1       | Tomas Varga's withdrawal of $640.66, which screening holds                                                                                                                                                                                           |
| Travel Rule reviews       | 1       | Mara Lind's send of 85.00 ACUSD to a provider that is not on the list                                                                                                                                                                                |
| Approvals                 | 1       | Morgan asked to mark Kofi Mensah's send of 120.17 ACUSD failed. Riley can approve it, or Morgan withdraw it                                                                                                                                          |
| Parked transfers          | 4       | Jordan's $90.17 withdrawal; Priya Nair's deposit of $600.14, sent back after it was spent, which takes two people to keep settled or mark returned; Kofi Mensah's send of 120.17 ACUSD; Casey Wells's send of 480.00 ACUSD, which the freeze stopped |
| Other stuck transfers     | 1       | Ines Moreau's withdrawal of $320.00, held back by its dead event                                                                                                                                                                                     |
| Dead outbox events        | 1       | That withdrawal's `transfer.created`, which died while screening was down. Requeue it and the withdrawal goes on                                                                                                                                     |
| Stuck orders              | 1       | Elena Ruiz's limit buy of 5 NOVA, placed more than two days before and no longer asked about                                                                                                                                                         |
| Stuck conversions         | 1       | Elena Ruiz's conversion of $250.00, submitted more than a day before and no longer asked about                                                                                                                                                       |
| Differences with the bank | 2       | $1.00 the bank kept from Elena Ruiz's deposit of $310.18, and a credit of $75.00 no record fits                                                                                                                                                      |
| Emergency stop            | Off     |                                                                                                                                                                                                                                                      |

The console's home shows these counts, and each list shows the same
records.

Under Reconciliation there is a statement for every day since the past
began. Three months of them agree with the ledger to the cent. The next
day has the two breaks, and the days since have nothing new. What a
visitor moves is on a statement only after midnight UTC, and until then
the page counts it as not covered yet. Between 00:10 UTC and the reset,
the statement of the evening is in as well. Priya Nair's returned
deposit is then a third break, and a true one: the bank took the $600.14
back and the ledger could not. A break of the world can be ended once
until the reset, as its other records.

Under Alerts (`/ops/alerts`) four are open a moment after the first look: for
the dead event, the transfers, the order and the conversion that are stuck. The
decisions have not waited for a day, and no money waits in a review. Under
"Past alerts" is the stop that Morgan Diaz forgot: turned on for a piece of work the
day before the breaks, told after half an hour, taken by Riley Chen, and over ten
minutes after Morgan turned it off. A visitor sees one begin by turning the
stop on as Morgan: the demo looks every 20 seconds and tells after a minute
(`DEMO_ALERT_TIMINGS`), where a product takes half an hour. Its schedule comes
once a day, so only a day and a half without a run is late there.

Under Integrations (`/ops/integrations`) there is no API key and one
webhook endpoint, which Morgan Diaz added about twenty minutes before the
reset: every event type, to the sink inside the app. It has a delivery
for each transfer of the world that settled, failed or was returned
after it was added, all delivered. That of the returned deposit took a
second try, since the sink answers the first try of every
`transfer.returned` with a 503. The build's check fails a world whose
deliveries came out otherwise.

### How the world is built

**The last days are played.** They go through the app's own functions,
the ones the routes call, with a clock the build moves on by hand: a
record is created, then the clock moves past the mock providers' delay
and background work runs, as the tick would. So the ledger balances,
every record has its timeline and its audit rows, and the mock providers
hold the records the app handed them. The mocks write into the reset's
transaction, and only the build sees its clock and that transaction
(`withRouteRuntime`). Once the build is over, the transaction refuses
every query from it, so a mock call that missed its deadline cannot write
later through a connection the pool has handed to someone else.

What Jordan did last, what waits for a decision and the freeze happen in the
half hour before the reset. The stuck order and the stuck conversion are placed
more than two days and more than one day before, so that by the reset they
are past the age at which background work asks about them. The day before
that order has nothing but two deposits, and agrees with the bank. Those
days are set to an hour of the afternoon in UTC, whatever hour the world
is built at. Two states would take hours of retries, and are
set the way the integration tests set them: the outbox's retries of the
two payouts whose provider is down for every try run out (their last
attempt then parks them for real), and Ines Moreau's event dies.

**The three months before are written.** Played, their 64 records make
about 26,000 round trips to the database, two minutes at 5 ms each, and a
reset has fifty seconds. So `written.ts` works out the rows the flows
would have left and writes them in batches, one INSERT for each table, in
fewer than 200 round trips:

- The steps, the audit rows and the events go through the functions the
  flows call, and every transfer, order and conversion is handed to the
  mock of its provider, which says how it ended.
- The money is posted through the ledger's own `post`, with a journal of
  the flows' own templates for every step, in the order things happened.
- The bank's statements are worked out from what the mock bank was handed,
  never from the ledger, and pass the importer's checks. The first run of
  background work after that matches them for real.

A test plays one of each act through the real flows, writes the same acts,
and compares every row of every table. A flow that changes, and leaves the
written past behind, fails there.

Both parts have the world's time in every row, also where the app leaves
it to the database: the steps of a timeline, the journals, the audit log
and the outbox events. Only `updated_at` can say the moment of the reset.

The build checks itself before it commits: the ledger balances, every
record is in its planned state, one account is frozen, the past is as long as
it should be and nothing in it waits, the outbox holds nothing unfinished but
the one dead event, each queue holds what the table above says, and the bank
and the ledger differ by the two planned breaks and nothing else. A world that
comes out differently is not kept.

### The reset

`resetDemo(db, now)` does all of this in one transaction, under a lock
that makes two resets run one after the other:

1. It refuses, and changes nothing, unless demo mode is on.
2. On a database that is not marked as the demo's yet, it does the
   first build: it refuses, and changes nothing, when the database
   holds anyone who is not a persona (`othersInDatabase`), and
   otherwise marks it with `markDemoDatabase` and goes on. So a new
   deployment sets up its own database, and no secret has to leave it.
3. It refuses, and changes nothing, when the personas'
   authenticators in the database were written with another
   `AUTH_SECRET` than the one it runs with. The route is the exception:
   it runs with the deployment's own secret, the one sign-in reads, so
   it writes them again and repairs what such a script broke.
4. It locks every table it is about to empty, and looks at the people
   once more. It takes them in the order in which the app does
   (`tablesToLock`), so a request that is under way finds free what it
   still needs, and ends. What a request writes on a second connection
   while it holds its first, as every call to a mock provider does, comes
   last. A reset that had that table would wait for the request, and the
   request for the reset. For the case nobody thought of it asks in short
   tries, half a second for a table that is in use, and lets go of all of
   them before the next one. Only for the first table does it wait with all
   the time that is left. Every write with a key has that one to its end, so
   on a busy night half a second would never do.
5. It empties every table of the schema but four, which it keeps:
   `demo_meta`, `ledger_store`, which says that the ledger is in
   Postgres, and the counters of what callers may still do,
   `rate_limit_buckets` and `auth_rate_limit`, so a reset hands nobody
   a fresh allowance. A table added later is emptied unless it is named
   in `KEPT_TABLES`, and a test fails for one that is in the database
   and in neither list. Sessions and temporary visitors go with the
   rest.
6. It writes the reference data, the personas and the world again.
7. After a reset, it moves the epoch on by one and sets `reset_at`. A
   first build leaves the epoch at 1.

A failure at any step rolls all of it back, and the old world stays.
The transaction holds every table while it runs, so it is bounded, for
itself alone: 15 seconds of waiting for another reset (the later one
then gives up and says another reset is running) and as long for all the
tables, 45 seconds for one statement, 30 seconds of silence from the
client, as from a function that was frozen, and 50 seconds in all where
Postgres has `transaction_timeout`. A reset takes about two seconds next
to its database, whatever the database held, and makes about 3,100
round trips to it: 16 seconds at 5 ms each, and a few seconds behind a
pooler in the same region. A test holds it under 3,500.

`POST /api/cron/demo-reset` (`runCronDemoReset`) runs it, called like
the other cron routes with `CRON_SECRET`, and `GET` does the same for
the platform's scheduler. Outside demo mode both answer 404 before
anything else. The route resets once a night: a call skips, and says so,
when the world was built since the night began at 03:00 UTC
(`src/domain/demo/night.ts`). A world reset by hand during the day is
reset again the next night. `?force=true` on the `POST` resets anyway.
It answers with the status, `reset`, `built` or `skipped`, the epoch
and when the world was built.

### The schedule

The platform runs it once a night, `0 4 * * *` in `vercel.json`. Its
documentation says the free plan allows 100 cron jobs per project, each
at most once a day, started at any point within the hour it names: so
between 04:00 and 04:59 UTC. A run that fails is not retried. The reset
is a second entry there, next to the daily job, rather than a step of
the daily job: each has its own function, time limit and log, and a
failed reset does not stop the clean-up. On a deployment that is not
the demo the route answers that nightly call with 404: such a
deployment should remove the entry from `vercel.json`.

`.github/workflows/demo-reset.yml` is the fallback, due at 05:30 UTC: it
calls the route, which skips when the platform's run worked. GitHub
starts such a run when it has room, on the live demo about seven hours
late. So the route asks whether this night has had its reset, and not
how old the world is. With a limit of six hours the demo was reset a
second time at noon, under whoever was looking at it. The workflow runs
only where the repository variables `SITE_URL` and `DEMO_MODE` (`on`)
are set, which a fork does not have, and passes without calling when
the secret `CRON_SECRET` is missing. Run it by hand with "force" to
reset at once. It fails on any answer but a reset, a first build or a
skip.

### After a deploy that changes the world

A deploy brings new code and new tables, and leaves the world as the
last reset built it. When the change touches what the world holds, or
what the tour needs of it, reset the demo as soon as the deploy is live:
in the repository's Actions, open "Demo reset", press "Run workflow" and
tick "force". Without force the route skips when this night has had its
reset. The run's summary then says "Demo reset: reset".

Until then the new code meets the old world. The Travel Rule is an
example: an address saved before it does not say who receives, so the
tour's withdrawal to "Watched wallet" is refused with 409
`DESTINATION_DETAILS_NEEDED`.

### Setting up and by hand

A new demo sets itself up: deploy it with demo mode on and its own
database, migrated, then make one call to the route with `force`, or
run the fallback workflow by hand with "force". That first call marks
the database and builds the world. The runbook has the steps.

The scripts are for a database on this machine. The deployment never
needs them, and none of its secrets has to leave it
([docs/deploy.md](deploy.md)):

- `pnpm demo:seed` sets up a new demo database: reference data and
  personas, the mark, then the world. On a database that has the world
  already it changes nothing and says to use `pnpm demo:reset`.
- `pnpm demo:reset` runs the same reset as the route, whatever the age
  of the world, and does a first build on a database that is not
  marked yet.

Both run in demo mode only, with the demo's settings, `AUTH_SECRET`
among them, and refuse with a sentence otherwise: when a setting is
missing or wrong, and when their `AUTH_SECRET` cannot read the
authenticators the database holds. Give them their settings in the
shell, never in `.env.local`, and give the app the same ones: it reads
the personas' authenticators with the `AUTH_SECRET` the seed wrote them
with. On the Postgres of `docker-compose.yml`, in one shell:

```bash
docker compose exec postgres createdb -U acme acme_demo
export DEMO_MODE=on \
  DATABASE_URL=postgres://acme:acme@localhost:5432/acme_demo \
  CRON_SECRET="$(openssl rand -hex 24)" AUTH_SECRET="$(openssl rand -hex 32)"
pnpm db:migrate   # the tables first
pnpm demo:seed    # the mark, the personas and the world
pnpm dev          # the app, with the same settings
```

Then open http://localhost:3000/demo.

### Many visitors in the same minute

A link to the demo can bring many people at once. An instance of the app
has five connections to the database (`DATABASE_POOL_MAX`), so a request
never asks for one of them while it holds another. Three routes do their
work on connections of their own: `sign-in`, `visitors` and
`authenticator/setup`. Their contracts say so (`transaction: 'own'`,
[docs/api.md](api.md#1-write-the-contract)), and `defineRoute` holds no
transaction around them. With one, five sign-ins at once would take the
whole pool, and each would wait for the others.

People who come in while the demo resets wait for it. A new customer whom
the reset takes away in the same moment is asked to try again in a minute.

`src/app/api/demo/many-visitors.integration.test.ts` runs every route of
the demo on a single connection, 32 visitors at once on five, and the reset
while people come in without a pause. On a production build of the demo, 60
sign-ins at once took 0.2 seconds at the most on a laptop, and a reset came
through on its first try with 16 people coming in.

## Guard rails

The demo is open to anyone. These limits keep it small, shared fairly
and free of what visitors type. They hold in demo mode only: with it
off, nothing below runs, and a test sends every route of the app past
every limit to prove it (`src/server/demo/limits.routes.test.ts`).

### They are on requests, not on services

`defineRoute` applies every limit below to a request as it comes in
(`src/server/demo/limits.ts`). The services behind the routes never
ask. The nightly reset builds the demo world by calling those services
directly, with demo mode on, and is never held back by a cap
(`src/server/demo/limits-services.integration.test.ts`).

### Amount caps

Smaller than the product's own limits, and enough for the tour. The
constants are in `src/domain/demo/limits.ts`.

| What         | Most in one request          | Code                        |
| ------------ | ---------------------------- | --------------------------- |
| A deposit    | $5,000.00                    | `DEMO_DEPOSIT_TOO_LARGE`    |
| A withdrawal | $2,000.00, or 2,000.00 ACUSD | `DEMO_WITHDRAWAL_TOO_LARGE` |
| An order     | 25 shares                    | `DEMO_ORDER_TOO_LARGE`      |
| A conversion | $2,000.00                    | `DEMO_CONVERSION_TOO_LARGE` |

A request past a cap is answered 422 with its code, a sentence such as
"In the demo, a deposit is at most $5,000.00.", and the field it is
about in `errors`, so the form shows it under the field. A request at
the cap goes through. In demo mode the money forms' hints name the caps
in place of the product's limits, such as "From $1.00 to $5,000.00 per
deposit in the demo.", so a visitor reads a cap before meeting it.

### Limits over time

The product's limits for 24 hours and 30 days hold in the demo too
([what may leave](limits.md)). Taking the tour never reaches one, however
often:

- **They count one browser.** Every visitor is the same Jordan, so the sums
  are what came from the browser that asks, and what the demo's world moved
  before anybody came. What another visitor sent is left out, or one of them
  could use up the limits for the next.
- **Jordan is on the level Standard**, since the checks passed before the
  three months of the world begin. $10,000 may leave in 24 hours. The write
  budget lets one address take the tour 83 times in a day, which is $2,075.
  A visitor who plays Morgan can put Jordan on New, and there is still room
  for dozens. A test takes them all
  (`src/server/demo/limits-over-time.integration.test.ts`). A visitor who
  sends 2,000.00 five times instead has used the day up, and the bar says
  that the tour is over for their browser until the next day.
- **A deposit that a visitor makes cannot leave for 5 days**, and the page
  says so once it has arrived. The world's own deposits are free to leave.
- **Money from a sale that a visitor makes cannot leave before the next
  weekday**, and the page says so once it has filled. It is held for their
  browser alone. The world's own sales are free to leave.
- **Both hold back dollars, and never ACUSD.** In a product they hold back
  either, since one turns into the other. In the demo another visitor can
  spend all that Jordan has. A deposit of this one would then hold back the
  ACUSD that signing in adds, and the tour could not send it (`roomFor` in
  `src/server/limits/room.ts`).
- **What a visitor releases as Riley is added up** for their browser alone.
  The fourth tour in a day makes it $100.00, so it takes Morgan as well. The
  tour and the page of the hold both say so.

### Write budget

Every request through `defineRoute` that changes something counts
against the budgets below, on top of the route's own rate limit. A
request from someone signed in counts against all three; a public
write, such as the demo's own sign-in, against the address alone. Reads
are never counted, and neither are the scheduled routes under
`/api/cron`. Better Auth's own endpoints under `/api/auth` are not
built with `defineRoute` and are not counted here. The code sets their
limit to 100 requests a minute for each address and path (`rateLimit`
in `src/server/auth/better-auth/auth.ts`), and Better Auth keeps its
own stricter rule on the sign-in paths: three in ten seconds.

| Per                 | Writes | In         | Code                         |
| ------------------- | ------ | ---------- | ---------------------------- |
| Address             | 100    | 10 minutes | `DEMO_ADDRESS_RATE_LIMITED`  |
| Address, in a day   | 500    | a UTC day  | `DEMO_ADDRESS_DAILY_LIMITED` |
| Session (a visitor) | 40     | 10 minutes | `DEMO_SESSION_RATE_LIMITED`  |
| Person, every visit | 1,000  | 10 minutes | `DEMO_USER_RATE_LIMITED`     |

Every visitor who picks a persona gets a session of their own, so the
budget that a visitor meets is the one of their session, and one
visitor cannot spend what the others have. For the same reason, in demo
mode a route's own rate limit is counted per session, not per person.
The budget per person is a backstop that keeps the database from
filling up, far above what visitors reach. The day's budget per address
keeps one network from filling the queues and Jordan's history for
everyone after it: a hundred writes every ten minutes, all day, would be
thousands. The tour is fewer than ten writes. A spent budget answers 429, with `Retry-After` and
`retryAfterSeconds` saying when the window ends.

The address is read from `x-forwarded-for`, first entry, then
`x-real-ip` (`clientAddressKey` in `src/server/http/rate-limit.ts`).
Vercel's documentation of its request headers says `x-forwarded-for`
holds the public address of the client and that the platform
overwrites it, and does not forward one a client sent, to prevent
spoofing. That is why the app trusts it there. Off that platform it is
only as good as the proxy in front.

- An IPv6 address counts by its first 64 bits, the block one home or
  device is usually given. An IPv4 address written as IPv6, in either
  form, counts as the IPv4 address. A port and brackets are taken off.
- A request with no address, or something that is not one, counts
  against a single bucket that all such requests share.
- **A CDN or another proxy in front of the platform** changes what this
  sees. The platform then takes the proxy for the client and writes the
  proxy's address into `x-forwarded-for`, so every visitor behind it
  shares the proxy's few buckets, and one busy visitor uses up the
  budget of everyone else behind the same proxy. Keep the demo without
  one, or raise the budget per address.

The counts live in `rate_limit_buckets`, the table of the route limits.
The nightly reset keeps that table, so a reset gives nobody a fresh
allowance.

### What makes a demo person cannot change

The personas are shared by every visitor, so a change to one is a
change for everyone until the nightly reset. In demo mode these are
refused with `DEMO_PERSON_FIXED` and a sentence that says why
(`src/server/demo/persona-guard.ts`, and
`src/server/auth/better-auth/served-endpoints.ts` for sign-in). A
visitor who started as a new customer is not a persona, and keeps every
one of them.

| A visitor as       | Tries to                                                                              | In demo mode                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| An ops admin       | change a persona's roles                                                              | refused                                                                                                                                       |
| An ops admin       | change the roles of a made-up customer of the world                                   | refused: their records fill the queues for the next visitor                                                                                   |
| An ops admin       | take the customer role from anyone                                                    | refused: their records would be out of reach. Asking for a staff role for a new customer still works.                                         |
| A reviewer, admin  | freeze the account of a persona, or of a made-up customer of the world                | refused: every visitor needs them. The account of Casey Wells is there to be frozen, and so is that of somebody who started as a new customer |
| An ops admin       | ask to take the second factor of one of them away                                     | refused, for Casey Wells too: the next visitor signs in as the same person                                                                    |
| Any persona        | set up an authenticator, confirm one, or make backup codes                            | refused, and told to start as a new customer to try it                                                                                        |
| Anyone             | ask for a new password, or sign in with a backup code                                 | not served in demo mode: the pages say to pick a person on `/demo`                                                                            |
| Any persona        | add, rename or remove a passkey                                                       | refused: it would sign one visitor in for all. The page says to start as a new customer to try it                                             |
| Any persona        | turn the second factor off, or change the password                                    | not served at all, in any mode: the endpoints are closed                                                                                      |
| Anyone             | sign in with a password, a persona's or anyone's                                      | not served in demo mode: the personas are entered from `/demo` only                                                                           |
| Anyone             | sign in with a passkey                                                                | not served in demo mode: the demo shows a passkey at step-up                                                                                  |
| Any persona        | sign out the other sessions                                                           | refused: they are other visitors                                                                                                              |
| A customer persona | remove an address the demo world gave them                                            | refused: the tour needs "Watched wallet". Adding addresses and removing their own additions still works.                                      |
| A customer persona | save, send or answer the checks of onboarding, or save or send a business application | refused, and told to start as a new customer to go through it                                                                                 |
| An ops admin       | turn on the emergency stop, or pause a type of event                                  | allowed for one switch each hour, all switches together, and turned back off on its own (below)                                               |

An address counts as the world's by what it is: one of the two the
world gives, by its name and its address (`PERSONA_ADDRESSES` in
`src/server/db/seed.ts`), or the one a stranger left in the account of
Casey Wells. In the demo a visitor names an address from a list that
holds none of these names, so one they add is always theirs to remove.
The linked bank accounts are a fixed list, and no route removes one.

Every other write a persona can make was gone through too. These change
what the next visitor finds, and are left as they are, because they are
what the demo is for and the nightly reset puts them back:

- spending and moving money: deposits, withdrawals, orders, cancelling
  an open order (the world's open limit order among them), conversions;
- adding a withdrawal address, with its name, its provider and who
  receives there picked from lists;
- working the queues as staff: identity and business reviews, holds,
  Travel Rule records, parked
  transfers, orders and conversions stuck at a provider, dead events of
  the outbox;
- the staff roles of visitors who started as new customers.

The staff people are shared too. A visitor as Riley can reject every
new hold, and one as Morgan can work every queue empty, until the reset
builds them again. Only staff of each visitor's own would stop it, and
the demo keeps one Riley and one Morgan so a visitor can find them.

### Switches turn themselves back off

A visitor as an ops admin can turn on the emergency stop, or pause a
type of event, and leave. Nothing would settle for anyone until the
nightly reset. So in demo mode a switch that has been on for ten
minutes (`DEMO_SWITCH_LIFETIME_MS`) is turned back off by the next
background run, the scheduled tick or the run after any request, as the
system, with an audit row whose note is `DEMO_TIME_LIMIT`
(`src/server/demo/switches.ts`). Every background run does that first,
so the work a switch holds back never waits on it past its ten minutes.

And a switch cannot be kept on by turning it on again. In demo mode a
switch that is on cannot be turned on, with `DEMO_SWITCH_ALREADY_ON`,
and one switch, any of them, can be turned on each hour, by anyone,
with `DEMO_SWITCH_ONCE_AN_HOUR` and `Retry-After`, counted from the
moment it was turned on (`DEMO_SWITCH_TURN_ON_EVERY_MS`). The allowance
is one for all of them: counted per switch, the stop and then a type's
own pause would hold that type back for twenty minutes. So nothing is
held back more than ten minutes in any hour. The outbox screen says so
in one line.

### The staff screens are public in the demo

Anyone can be Morgan or Avery, so everything the ops console shows is
shown to anyone: the customers, their transfers and the audit log. That
is why nothing a visitor types is kept as free text (below), and why in
demo mode the last error of an event that was not a provider's shows
one fixed sentence instead of its first line (`WITHHELD_LAST_ERROR`):
a database error can name a host or a role. One thing a visitor does
type is an ACUSD address, which every visitor acting as staff then
sees. The demo is for made-up values: an address that belongs to
someone does not belong in it.

### Each tour belongs to its browser

Every visitor who picks Riley is the same Riley. Without a rule, one
visitor as Riley could reject the hold another visitor is about to
release, and one as Morgan resolve another visitor's parked transfer.

So each browser gets a journey: 32 random bytes in an httpOnly,
SameSite=Lax cookie, `acme.demo_journey`, which `POST /api/demo/sign-in`
and `POST /api/demo/visitors` set when they succeed. The cookie holds
the id and an HMAC-SHA256 of it, under a key derived from `AUTH_SECRET`
with a label of its own, never the secret itself. On HTTPS it is
Secure, with the `__Host-` prefix: a browser keeps it only when this
host set it, on the path `/` and with no `Domain`, so a page of a
sibling subdomain cannot plant one. On a local run over HTTP, as the
end-to-end tests run, it is neither, since a browser would drop a
Secure cookie there. A browser keeps its journey when it switches
person, and a new browser gets a new one. It lasts a week.

The server reads only a value it signed. One of another shape, with no
signature, or with one that does not match is not read, and signing in
or starting a new customer replaces it (`src/server/demo/journeys.ts`).
So a new `AUTH_SECRET` ends every journey: the ops actions on what a
visitor made before then are open to nobody until the nightly reset.

In demo mode `defineRoute` records the journey of the record a customer
write makes, in the write's own transaction: a transfer, an order, a
conversion, or an identity or business application. The table, `demo_journeys`,
keeps a SHA-256 hash of the journey, never the id, so what it holds is
no use as a cookie. A visitor who starts as a new customer is recorded too,
so only their own browser can freeze that account. A hold has no row: it
belongs to the journey of the transfer it holds. The integrations service records the journey of an
API key and of a webhook endpoint a visitor makes in the console, the
same way, and a delivery belongs to the journey of its endpoint.

Every gate of an ops action on such a record asks one more rule, last
(`needsSameTour` in `src/domain/ops/gate.ts`): the caller's browser
holds the record's journey. Anyone else, from another browser or from
one with no journey, still sees the record. Its button is disabled with
the reason, and the server refuses with 403 `DEMO_OTHER_TOUR` and the
same sentence, which names who fits the action: "This belongs to
another visitor's tour; continue as Riley from the same browser that
made it."

| Action                                         | Who fits |
| ---------------------------------------------- | -------- |
| Release or reject a hold                       | Riley    |
| Approve or reject an identity application      | Riley    |
| Decide a business application                  | Riley    |
| Decide the Travel Rule record of a send        | Riley    |
| Freeze the account of a new customer           | Riley    |
| Ask to let that account go on                  | Morgan   |
| Resolve a parked transfer                      | Morgan   |
| End an order at the broker                     | Morgan   |
| End a reconciliation break about such a record | Morgan   |
| Poll a conversion again                        | Morgan   |
| Requeue a dead event of such a record          | Morgan   |
| Rotate or revoke an API key                    | Morgan   |
| Pause, resume or give an endpoint a new secret | Morgan   |
| Send a webhook delivery again                  | Morgan   |

A dead event belongs to the journey of the record it is about, its
aggregate: a dead event of one visitor's transfer is requeued only from
that visitor's browser. A hold's decision is an event on the transfer
it holds.

A record with no journey stays open to every visitor: the demo world's,
and one made from a browser that holds none. Outside demo mode the
cookie is never read or set, and the table is never written or read.
The nightly reset empties the table with the rest.

What it leaves open:

- The world's records can still be worked by anyone, by design: they
  are there for every visitor to try. Each exists once, so after one
  visitor has decided a hold or an application the next finds that
  queue empty until the nightly reset. The demo page says so under
  "Staff", and the console says it above its queues with the way to a
  case of one's own (`src/components/demo/DemoQueueNote.tsx`): the
  tour for a hold, a new customer for an application.
- What a visitor does as Jordan, every visitor as Jordan sees and can
  act on as Jordan, such as cancelling an open order.
- Actions on no such record: requeueing a dead event of any other
  record, a switch, which turns itself off within ten minutes, and the
  staff roles of a visitor's new customer. Morgan sets a person's roles
  as a whole set, so another visitor as Morgan can ask for a staff role
  for that new customer, or remove one the visitor added. A role that
  can act still needs someone else, such as Riley, to approve it.
- The world's webhook endpoint, like the world's other records. A
  visitor can pause it, and then no webhook is made for it until
  someone resumes it: the transfers that end meanwhile are in the
  partner API's events list, and never delivered. Someone
  who checks the webhook after the tour then finds no new delivery. Anyone can resume it.
- At most ten endpoints are active at once, in the demo as anywhere
  (`MAX_ACTIVE_WEBHOOK_ENDPOINTS`). A visitor who makes nine of their
  own fills them, and only that visitor's browser can pause one, so
  until the nightly reset nobody else can add an endpoint without
  pausing the world's. It costs that visitor about a dozen writes of
  their budget, and it takes from the others the making of an endpoint,
  not the world's endpoint and its deliveries.

### Webhooks go to a sink inside the app

In demo mode no webhook leaves the app, whatever an admin types. Two
things hold it:

- **The URL is fixed.** An endpoint can have one URL,
  `https://webhook-sink.example.org/demo` (`DEMO_WEBHOOK_URL`), and
  anything else is refused with `DEMO_WEBHOOK_URL_FIXED` under the
  field. The form shows that URL and cannot be changed. The address is
  a made-up one under `example.org`, so a visitor sees what a real one
  looks like.
- **The sender never calls out.** Each try of a delivery is signed as
  anywhere else, and then, in demo mode, handed to the sink
  (`src/server/demo/webhook-sink.ts`) in place of the network call,
  whatever URL the endpoint holds. An endpoint written into the
  database by hand still sends nothing out.

The sink does what a receiver should. It checks the signature with its
copy of the endpoint's secret, answers 401 when that fails and 200 when
it holds, and keeps what it received in `demo_webhook_receipts`, in the
transaction of the try. To show a retry, it answers 503 to the first
try of every `transfer.returned` and takes the next one, about a minute
later. The page of a delivery shows each try and, under "What the
demo's sink received", each receipt: "Signature checked", the status
the sink answered and the body. Outside demo mode the table is never
written and the section is not shown.

A visitor as Morgan can make an endpoint of their own, see its signing
secret once, rotate it, pause and resume it, and send a delivery again.
Making a key or an endpoint, or a new secret for either, asks for a
code, which the dialog offers as for any other step-up. An API key
made in the demo opens the partner API of the demo, which serves the
same made-up records the console shows. The nightly reset empties the
keys, the endpoints, their deliveries and the sink's receipts with
everything else, and builds the world's endpoint again with a new
secret.

### Nothing a visitor types is kept as free text

Every form and write route that a customer or a visitor can reach, as
a customer or as one of the staff personas, was gone through for fields
that are not a choice from a list or a number. Almost everything is a
choice already: the onboarding answers, the company and the people of a
business application, the order side and type, the
conversion direction, and every note and reason in the ops console.
What is left:

| Where                                                      | Field                                      | Why it is safe                                                                                                                                                                                                                                   |
| ---------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Add an address (`POST /api/v1/destinations`)               | `label`                                    | **Fixed.** In demo mode the name is a choice from a list (`DEMO_DESTINATION_LABELS`), and anything else is refused with `DEMO_LABEL_NOT_OFFERED`. A typed name was kept, and shown to the next visitor as the same persona and in the audit log. |
| Add an address                                             | `details.recipientName`                    | **Fixed.** In demo mode the person who receives is a choice from a list of made-up names (`DEMO_RECIPIENT_NAMES`), and anything else is refused with `DEMO_LABEL_NOT_OFFERED`. The provider is a choice from the vendor's list everywhere.       |
| Make an API key (`POST /api/ops/v1/api-keys`)              | `name`                                     | **Fixed.** In demo mode the name is a choice from a list (`DEMO_API_KEY_NAMES`), and anything else is refused with `DEMO_LABEL_NOT_OFFERED`. The console and the audit log show it to every visitor.                                             |
| Rename a passkey (`PATCH /api/v1/me/passkeys/{passkeyId}`) | `name`                                     | **Fixed.** In demo mode the name is a choice from a list (`DEMO_PASSKEY_NAMES`), and anything else is refused with `DEMO_LABEL_NOT_OFFERED`. A new passkey is named by the server.                                                               |
| Add a passkey, and step-up with one                        | what the browser answers                   | Bytes that are checked and thrown away. The credential id, the public key and the known ways to reach the device are kept, and shown to nobody.                                                                                                  |
| Add a webhook endpoint                                     | `url`                                      | **Fixed.** In demo mode it is `DEMO_WEBHOOK_URL`, and anything else is refused with `DEMO_WEBHOOK_URL_FIXED` ([above](#webhooks-go-to-a-sink-inside-the-app)).                                                                                   |
| Add an address                                             | `address`                                  | `0x` and 40 characters from 0 to 9 and a to f. It cannot carry words. It can be a real wallet's, which staff screens then show: the demo is for made-up values.                                                                                  |
| Every API request                                          | the `x-request-id` header                  | **Fixed.** In demo mode the server ignores it and makes its own. It was kept in audit rows, which the ops console shows.                                                                                                                         |
| Every write                                                | the `Idempotency-Key` header               | A version 4 or 7 UUID, hexadecimal only.                                                                                                                                                                                                         |
| Step-up (`POST /api/v1/step-up/verify`)                    | `code`                                     | Six digits. Checked, and kept only as the time step it matched.                                                                                                                                                                                  |
| Step-up, what the code is for                              | `request`                                  | Read with the contract of its route, as the write after it. Kept only as a digest.                                                                                                                                                               |
| Deposit, withdrawal, order, conversion                     | `amount`, `quantity`, `limitPrice`         | Decimal numbers.                                                                                                                                                                                                                                 |
| Deposit, withdrawal                                        | `fundingSourceId`, `destinationId`         | Must name one of the caller's own accounts or addresses. Looked up, not kept as sent.                                                                                                                                                            |
| The sandbox of a check                                     | the `reference` in the path                | Letters, digits, `_` and `-`, up to 128, and it must name an identity check of the caller's own.                                                                                                                                                 |
| Ids in paths                                               | `orderId`, `holdId`, `userId` and the rest | Looked up. A switch `key` must be one the app knows.                                                                                                                                                                                             |
| Sign-in (`POST /api/auth/sign-in/email`)                   | `email`, `password`                        | Not served in demo mode. Elsewhere compared with the account, never kept.                                                                                                                                                                        |
| Second factor                                              | `code`                                     | Six digits.                                                                                                                                                                                                                                      |
| Every sign-in                                              | the browser's user agent and address       | Better Auth keeps them on the session row. Nothing in the app shows them, and the nightly reset empties the table.                                                                                                                               |
| Reports of the content security policy                     | the report a browser sends                 | Cut to the directive, the origin and the path, 200 characters each, and written to the platform's log. Never kept in the database or shown.                                                                                                      |

The demo's own routes take a persona's key, a choice, or nothing.

### Search engines

`robots.txt` names the landing page as allowed and asks crawlers to
stay out of `/app`, `/ops`, `/demo`, `/api` and `/sign-in`. Those paths
also answer with `X-Robots-Tag: noindex, nofollow` (`next.config.ts`),
for a crawler that follows a link anyway. The sitemap lists the
marketing pages, which today is the landing page alone.

### The build check

`pnpm check:build` runs after `next build`, in CI with demo mode off
and on. It fails when a file the browser loads, or a page prerendered
at build time, holds the personas' password, an authenticator secret
(as text or in base32), the start all those secrets share, or a
persona's email address, and when that output holds a source map or a
development tool. It names the file and what it found, never the value,
and when the list of values cannot be read it stops with a fixed
message. Server code is not checked: the demo's sign-in runs there and
holds the credentials on purpose. The API reference and the generated
client are checked by `src/server/demo/credentials.test.ts`.

It also holds the tour to the demo's build. The page at `/demo` and the
tour's bar are in files that end in `.demo.tsx`, and `next.config.ts`
leaves those out while `DEMO_MODE` is off, so a product's bundle has
nothing of them. The check fails when a product's build holds the tour,
and when a demo's build does not. It reads `DEMO_MODE` too, so run it
with the value the build had.

## End-to-end tests

A browser walks through the app against a production build, in two
runs. The journeys run as a product would: every provider a mock,
sign-up off, and demo mode off, signing in through the form. The
demo's caps and write budgets belong to the demo, and the journeys test
the product; every amount they move stays under those caps all the
same. A second run, in demo mode, walks the demo as a visitor meets it
(below). The tests are in `test/e2e`, run by Playwright in Chromium,
and set up in `playwright.config.ts` and `playwright.demo.config.ts`.

```bash
docker compose up -d
pnpm exec playwright install chromium   # once, and after a Playwright update
pnpm test:e2e                           # every journey, about four minutes
pnpm test:smoke                         # the smoke tests only
pnpm test:e2e:demo                      # demo mode, about a minute with its build
```

`pnpm test:e2e` builds the app (`next build`), starts it
(`next start`) on port 3100, and gives it a database of its own,
`acme_e2e`, next to the one `pnpm dev` uses on the Postgres of
`docker-compose.yml`. Add `E2E_BUILD=skip` to start the last build
again without building, or pass a file or a title to run less, as in
`pnpm test:e2e held-withdrawal`. The files share that one database, so
they run one at a time: a run with more than one worker stops before
its first test.

| Setting            | What it does                                                                           |
| ------------------ | -------------------------------------------------------------------------------------- |
| `E2E_PORT`         | The port of the app under test. 3100 unless set                                        |
| `E2E_DATABASE_URL` | Its database. The name has to end in `_e2e`, because the tests drop it                 |
| `E2E_BUILD`        | `skip` starts the last build of `test/e2e/support/build.ts` again                      |
| `E2E_BASE_URL`     | Runs only the smoke tests, against that address (below)                                |
| `E2E_LEDGER_STORE` | `tigerbeetle` keeps the ledger there ([how](../CONTRIBUTING.md#before-a-pull-request)) |

The app's own settings for the run are in `test/e2e/support/settings.ts`.
Each one is set there, defaults included, so the shell and `.env`
files cannot change what the tests run against, and a unit test
(`settings.test.ts`, in `pnpm test`) fails when the app reads a setting
the list leaves out. Its `CRON_SECRET` and `AUTH_SECRET` are made-up
values for the local test server.

With `E2E_BASE_URL` set, nothing is built, started or seeded, and the
config picks the smoke tests alone: every other test signs in, moves
money and resets a database. Should a filter on the command line pick
one of them all the same, it stops before it signs in, resets or
calls the tick, and says why.

### What they cover

Each spec file in `test/e2e/journeys` reads as what a person does and
sees:

- **Business onboarding.** Sam applies for a business, a reviewer asks
  for a change and then approves it, and the business deposits.
- **Onboarding.** Sam answers the questions, finishes the identity
  check, which sends it to a reviewer, and waits. Riley approves it.
  Sam's page learns of it by itself, and Sam can deposit.
- **A deposit** shows as processing and its money as pending, then as
  completed, and only then is the money available. The test judges by
  the order of what it saw (a balance, then the transfer, read one
  after the other) and not by how fast the bank or the runner is.
- **A deposit the bank sends back** (cents ending in 13) never shows as
  completed, on the screen or in any answer the screens were sent, and
  the balance never includes it.
- **Buying shares.** A market order fills, each fill costs its shares
  times its price rounded up to the cent, and the shares and the
  dollars move by exactly the fills on the order's page.
- **Converting dollars to ACUSD** is in progress, then done, and both
  balances are right.
- **A held withdrawal** (cents ending in 66) asks Jordan for a code, is
  held by screening, and shows Jordan only that it is in review. Riley
  releases it behind a code. With nobody watching, the scheduled tick
  pays it out, and Morgan sees its postings and audit trail. Before
  each code is typed, the same request sent straight to the API without
  one is refused with `STEP_UP_REQUIRED` and changes nothing, so the
  code is the server's rule and not only the screen's.
- **A second person's approval.** Riley asks to release a large hold, and
  the page says nothing has changed. Riley cannot approve the request.
  Morgan reads what it does and approves it behind a code, the withdrawal
  is paid out, and the hold names them both.
- **The Travel Rule.** Jordan adds an address at another provider and
  names who receives. The send goes out once the provider accepts, and
  the money comes back when it declines. One to a provider that is not on
  the list waits for Riley, who approves it behind a code, and Jordan
  reads only that it is processing. The database is told that the
  cool-off of the new address has passed.
- **Two fast clicks** on Deposit, as a double-click and as two clicks
  in the same frame, make one transfer.
- **No third party.** Every request the customer pages and the ops
  console make goes to the app's own host, and none is for analytics.
  Analytics are on for the run, and the landing page shows that the
  check would see them. One test also goes from the landing page
  through sign-in into the app within one page load, with a stand-in
  for the analytics script that sends views as the real one does, and
  no view goes out once the address has left the landing page.
- **Accessibility.** axe finds nothing on the landing page, sign-in and
  its code step, a missing page, the customer pages and the ops
  console, an order, a conversion, a hold and an identity application,
  and the dialogs that ask for a code and confirm an approval, at
  320 px and at desktop width.
- **Access.** A customer is refused the console, a reviewer the audit
  log, and an auditor reads a hold with no button to decide it. Each
  refusal is checked on the API too.
- **Alerts.** Morgan turns on the emergency stop and forgets it. Half an hour
  later a message says so, although the stop holds back everything else. Riley
  takes it, Morgan sees who has it, and it is over ten minutes after the stop
  is off, and not before. The database is told that the time has passed.
- **Integrations.** Morgan makes an API key behind a code and sees its
  secret once. The key reads the partner API, is refused a scope it was
  not given and an ops route, and its secret is gone once the page is
  left. Morgan revokes it with no code, and it is refused at once. A
  webhook endpoint takes another code, and its signing secret is seen
  once. Riley finds no Integrations in the nav, a notice on the
  page and 403 from its routes.

The smoke tests (`test/e2e/smoke.spec.ts`, tagged `@smoke`) only read:
the landing page, `/api/health`, `/api/version`, the sign-in page,
`robots.txt`, and `/demo`, which answers with its heading and a way in
on a demo and 404 anywhere else. They are safe against production, and
the landing page's analytics are not loaded, so the check counts no
visit.

### In demo mode

`pnpm test:e2e:demo` builds and starts the app as the public demo runs
it: demo mode on, an `AUTH_SECRET` made for the run and kept nowhere,
on port 3101 and a database of its own, `acme_demo_e2e`
(`E2E_DEMO_PORT`, `E2E_DEMO_DATABASE_URL`, and `E2E_DEMO_AUTH_SECRET`
to give the secret). The database is migrated and then built by one
call to the reset route, as a new deployment builds it: no seed script
runs (`test/e2e/support/demo-setup.ts`). It runs `test/e2e/demo` and the
smoke tests:

- picking a person on `/demo` lands in the app, a customer at `/app`
  and staff at `/ops`, under the banner, and its "Switch person" link
  leads back to `/demo`;
- the tour, from the landing page to its end, on a desktop and on a
  phone, by what its bar says and nothing else (`tour.spec.ts`): held,
  released, told to the exchange, then settled in the postings. It
  survives a reload, a detour and a second tab, leads through a payment
  that takes two people, goes on when another visitor has spent what Jordan
  had, stays left when the visitor goes back, and fits a small phone;
- the step-up dialog says what the code is for and offers the demo's,
  and "Use this code" then Verify makes the withdrawal;
- a menu link on the landing page glides to its part, and jumps for
  somebody who asked for less motion (`landing.spec.ts`);
- "Start as a business" lands at the business application. The visitor
  sends it, goes on as Riley in the same browser and approves it, and
  Dana's business moves money.
- "Start as a new customer" lands at onboarding, and the visitor sets
  up an authenticator app with the key the page shows;
- the sign-in page has no form and points to `/demo`, and the
  password endpoint answers 404, a demo person's password included;
- Riley approves the request the world starts with, which fails Kofi's
  parked send, and a send of 100.00 ACUSD takes Riley to ask and Morgan to
  approve;
- a deposit past its cap is refused under the field, and the hint
  named the cap first;
- the 41st write of one visit in ten minutes is refused with the
  budget's own message, through the API and in the form;
- Morgan finds the webhook endpoint the world starts with, its
  deliveries all delivered and one on its second try, and on that
  delivery the 503 and then the 200 the sink answered, each with
  "Signature checked";
- a forced reset through the cron route signs the visitor out, and
  `/demo` says the demo started fresh.

The budgets count per address, and every request of the run comes from
this machine, so each test sends its own made-up address in
`x-forwarded-for`, as the platform's proxy would. The test that resets
runs last.

### How they stay independent and steady

- **A fresh database for each spec file.** The global setup builds a
  template once per run, the way a local database is built:
  `pnpm db:migrate`, then `pnpm db:seed`, which adds the reference data
  and the seven personas with no balances, about two seconds. It adds the
  personas only to a database on this machine, so the run's database
  has to be on one, and the setup stops with a plain sentence when the
  personas are missing after the seed. It is not the demo world of `pnpm demo:seed`. Before the
  first test of each file, the app's database is dropped and copied
  from the template, which takes about a tenth of a second. The app
  keeps running and reconnects. So the files share one database and
  one server, and run one at a time (one worker). A journey that needs
  money deposits it first, and compares balances before and after
  rather than assume a starting amount.
- **Signing in** goes through the real form, with the persona's public
  password and the code its authenticator app would show, worked out
  as `pnpm persona:code` does. A persona signs in once per file and
  later tests reuse the session, because the form takes three tries in
  ten seconds from one client. A code is typed once, since step-up
  refuses one it has seen.
- **Background work** moves as it does in production: the kicks the app
  makes after a write and while a screen polls, and the tick route,
  `POST /api/cron/tick` with `CRON_SECRET`, where nobody is watching.
  The tests write to the database only to let time pass. The mocks settle
  in three seconds for the run (`MOCK_SETTLE_SECONDS`).
- **No sleeps.** A test waits for what the screen says, with a time
  limit. The console home and the queues write ages in words, by the
  browser's clock. A test that reads an age freezes that clock.
- **Retries.** None locally, so a flaky test shows. One in CI, and a
  test that needed it is named in the job's summary.

### In CI

The `e2e-build` job in `.github/workflows/ci.yml` builds the app once,
with the settings of the tests (`test/e2e/support/build.ts`), next to
the build job, and packs it without its cache and source maps (about
8 MB). The `e2e` job waits for both and runs in three shards, each with
its own Postgres service and server. A shard unpacks the build and
starts it with `E2E_BUILD=skip`, and installs the Chromium build that
the pinned Playwright names, kept in the Actions cache by that
version. When a shard fails it keeps the HTML report, the traces and
the screenshots as an artifact for 14 days.

Locally the three shards take about 100, 100 and 35 seconds of tests,
and one job would take about 235. Each shard also sets itself up
(install, Postgres, the browser's system libraries) before its tests,
so three shards cost about two more minutes of runner time than one
job and finish about two minutes sooner.

The `e2e-tigerbeetle` job starts the same build with its ledger in
TigerBeetle, and runs every journey on it in one go.

The `e2e-demo` job runs `pnpm test:e2e:demo` after the build job, with
a Postgres service of its own and a throwaway `AUTH_SECRET` it makes,
hides in the log and keeps nowhere. It builds the app itself, since
demo mode is set at build time.

After a push to `main`, `.github/workflows/smoke.yml` waits until
`/api/version` on production names that commit, giving up after 15
minutes, and then runs the smoke tests against it. The address is the
repository variable `SITE_URL`, the one the tick workflow uses, or the
demo's address when it is unset. In a fork it does nothing.

### Adding a journey

Put a spec file in `test/e2e/journeys` and import `test` and `expect`
from `test/e2e/support/test.ts`, which resets the database for the
file and gives each test `signedIn(persona)` and `tick()`. The steps
that several journeys take, such as a deposit, are in
`test/e2e/support/flows.ts`, and amounts read off the screen are
compared as exact numbers with `units` in `test/e2e/support/money.ts`.
Find elements by their role and name, as a person or a screen reader
would.
