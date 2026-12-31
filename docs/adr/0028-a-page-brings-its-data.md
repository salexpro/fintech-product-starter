# 0028: A page brings its data

Status: accepted

Date: 2026-12-30

## Context

The app asks its own API from the browser, with a cache that keeps what it has
read. Its pages are drawn on the server, for the person who looks. The two did
not know of each other. A press on a link showed a skeleton while the server
drew the page. In the console a second one followed, while the page asked for
its rows. It did so for a page somebody had left five seconds before, with its
rows still in the cache.

## Decision

- **A page brings what its parts would ask first.** The answers go into the
  browser's cache, under the keys its parts ask with.
- **The console and the long lists of the app ask the routes of the API** for
  it, in the same process, with the cookies of the person who looks (`asks` in
  `src/server/pages/ask.ts`). Every check of the route runs, so a page cannot
  show what the API would not. The other pages of the app read through the
  functions that their routes use too (`src/server/pages`), for the customer
  who is signed in.
- **The page on screen stays until the next one is there.** There are no
  loading files. If it takes more than a moment, a line at the top says so.
- **A link reads its page ahead for somebody who is about to press it:** the
  pointer or the focus stops there, or a finger is down (`AppLink`). Not for
  being in sight. For the links of a menu the outline of the page is read when
  they are in sight, which touches no data.
- **After a write no link opens a page from before it.** The client of the API
  says that something was written, so it holds for every form. The old pages
  are dropped as somebody leaves for another page, not at the write: Next.js
  can only drop them by drawing the page on screen again, and that may take a
  new key or somebody's backup codes off it (`src/lib/after-write.ts`).
- **After a write every list is read again when it is next opened.** That is for
  the Back button, which opens a page as it was. Next to an empty form, a list
  without the deposit that was just sent invites to send it again.
- **A write without an answer counts as one that happened.** The screen then
  asks again for all it shows. Somebody who looks whether their deposit went
  out must not see a list from before it and send it once more.
- **The console is drawn in the browser.** It writes each time in the zone of
  the person who reads it, and the server does not know that zone. Its data
  comes with the page all the same (`OpsData`).

A page that asks starts no background work, though its routes do for a payment
that is on its way (`src/server/work/quiet.ts`). An open page keeps asking until
the payment is done, and that keeps it moving.

These reads stay with the browser, and their parts of the page have a
placeholder of their height:

- **The page of one customer.** The API writes down who looked at a customer. A
  page that is read ahead would be written down too, for somebody who only
  passed the link.
- **The check of the ledger.** It reads every entry.
- **The addresses on the withdraw page.** With them the API asks a vendor who
  can receive, and nobody who sends to their bank should wait for that.

## What was turned down

- **Loading files with better skeletons.** They would still show on every press,
  also for a page that is in the cache.
- **Reading every page that a link in sight leads to.** Each is drawn from the
  database, and a list has a link in each row.
- **Reading the data ahead, and not the page.** It would leave a wait for the
  server on each press.
- **Dropping old pages at the write.** See above.

## Consequences

- To stop at a link costs the server a whole page, with its reads and its count
  against the rate limits.
- What the server drew can be up to a minute old: 30 seconds since it was read
  ahead, and 30 more since it was opened (`staleTimes` in `next.config.ts`,
  which Next.js calls experimental). What the browser asks for keeps its own
  time, and asks again. A screen on which a payment ends or a decision arrives
  says so, like a write.
- The browser's Back shows a page as it was, and its lists are read again if
  something was written since.
- A route that writes something when it is read must not be asked by a page.
- A page waits for the slowest of its reads. One that can take long belongs to
  the browser.
- Tests hold the keys and the questions together: `first-paint` for the app and
  for the console. The console's draws every page there is.
