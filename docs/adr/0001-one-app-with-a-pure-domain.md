# 0001: One app with a pure domain

Status: accepted

Date: 2026-11-29

## Context

A fintech product has a customer app, an ops console, an API and
background work. The usual first move is to split them: a frontend, a
backend service, a worker, each with its own deploy.

For a team of one to five that split costs more than it gives. Every
change crosses a network boundary and a release order. Types have to be
shared through a package or a generated client before there is a second
consumer to need them. The parts that carry the risk, the money rules,
end up spread across services where they are hardest to test.

The opposite mistake is one app where everything imports everything.
The money rules then depend on React and the request object, and moving
them out later means rewriting them.

## Decision

One Next.js app, with the rules kept apart from the framework.

- **One deploy.** Pages, route handlers and background work ship
  together from one repository. There is one version of the truth about
  what is running.
- **Three layers** under `src`, with imports going one way:

  | Layer        | Holds                                                  | May import                      |
  | ------------ | ------------------------------------------------------ | ------------------------------- |
  | `src/domain` | The rules: money, ledger, idempotency, access, step-up | itself, zod and `@noble/hashes` |
  | `src/lib`    | Code that may run in the browser                       | `domain`                        |
  | `src/server` | Database, auth, HTTP and other server-only code        | `domain` and `lib`              |

  `src/app` and `src/components` sit on top and use all three.

- **The domain is pure TypeScript.** No Next.js, no React, no database
  client, no Node modules, no clock and no randomness of its own. A
  function takes what it needs as arguments and returns a decision. The
  server layer does the reading and writing around it.
- **The boundary is checked, not agreed.** ESLint refuses an import that
  crosses a layer the wrong way, and `src/layers.test.ts` checks the same
  rules by reading the files.
- **Money writes go through route handlers.** They are the one place
  with a contract, an idempotency key and a step-up check. Server
  actions are not used for anything that moves money.
- **Vendors sit behind ports.** Auth, and later identity checks, payment
  rails and custody, are interfaces with a default implementation that
  runs locally.

## Consequences

- The rules are fast to test: most of them need no database and no
  mocks, only inputs and expected outputs.
- When a part needs to scale or deploy on its own, the domain moves to a
  service unchanged, and the server layer is what gets rewritten.
- Some code looks longer than it has to be. A route handler loads the
  data, calls a domain function, then writes the result, where one
  function with a query inside would be shorter.
- One deploy means one failure domain. A bad release takes the customer
  app and the ops console down together. Small changes and a tested
  build are the answer for now, not more services.
- The layers are a convention the tools enforce. A new top-level folder
  under `src` needs its rule added in both places.
