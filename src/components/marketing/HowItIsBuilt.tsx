import { ArrowUpRight } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { siteConfig } from '~lib/site'

import { inRepo, linkClass, NotBuiltYet, README_PATTERNS } from './Inventory'

export { inRepo }

export interface HardProblem {
  /** What goes wrong, as someone who runs a money product says it. */
  problem: string
  /** What stops it here. */
  answer: string
  /** Where to read on: paths in the repository. A test checks each. */
  links: { label: string; path: string }[]
}

export const HARD_PROBLEMS: readonly HardProblem[] = [
  {
    problem: 'A customer clicks twice, or a request is sent again',
    answer:
      'The money moves once. Every request carries an id of its own, and a repeat is recognised and answered with the first result.',
    links: [
      {
        label: 'How it works',
        path: 'docs/adr/0005-four-layer-idempotency.md',
      },
    ],
  },
  {
    problem: 'The bank is down, or answers late',
    answer:
      'The step is tried again, with the money still set aside. If it keeps failing it waits for a person on your team, and nothing shows as paid on a guess.',
    links: [
      { label: 'How it works', path: 'docs/adr/0006-postgres-outbox.md' },
      {
        label: 'What staff do',
        path: 'docs/runbooks/stuck-background-work.md',
      },
    ],
  },
  {
    problem: "Your books and the bank's do not agree",
    answer:
      'Each day is compared with the bank, line by line. Every difference is shown with its amount and what to do next, and nothing is corrected silently.',
    links: [{ label: 'How it works', path: 'docs/reconciliation.md' }],
  },
  {
    problem: 'A withdrawal looks wrong',
    answer:
      'It is checked before it leaves. A flagged one waits for a person on your team with its money set aside, and the customer is told only that it is in review.',
    links: [{ label: 'How it works', path: 'docs/flows/screening-holds.md' }],
  },
  {
    problem: 'Someone else gets into a signed-in account',
    answer:
      "Taking money out, adding an address to send to and the riskier staff actions each ask for a fresh code from the person's authenticator app, or for a passkey.",
    links: [{ label: 'How it works', path: 'docs/step-up.md' }],
  },
  {
    problem: 'One employee could move money alone',
    answer:
      'From an amount you set, one person asks and another approves. The money moves only then, and the record names both.',
    links: [{ label: 'How it works', path: 'docs/flows/second-approval.md' }],
  },
]

export interface DatabaseRule {
  /** What the database will not let happen. */
  rule: string
  /** The file the lines are from. A test checks they are still in it. */
  file: string
  code: string
  /** The one whose lines the page shows. The others link to their file. */
  shown?: boolean
}

export const DATABASE_RULES: readonly DatabaseRule[] = [
  {
    rule: 'A journal that does not balance cannot commit',
    file: 'src/server/db/migrations/0002_ledger_guards.sql',
    shown: true,
    code: `CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_journal_balanced();`,
  },
  {
    rule: 'A customer balance cannot go below zero',
    file: 'src/server/db/schema/ledger.ts',
    code: `check(
  'ledger_balances_customer_not_negative_check',
  sql\`\${table.accountKind} <> 'customer' or \${table.amount} >= 0\`
),`,
  },
  {
    rule: 'A posted entry cannot be updated or deleted',
    file: 'src/server/db/migrations/0002_ledger_guards.sql',
    code: `CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();`,
  },
]

/**
 * What goes wrong with money and what happens here in each case, in
 * words for someone who runs the product and does not read code. Each
 * row links to where an engineer reads on.
 */
export function WhatItHandles() {
  return (
    <section
      id="handles"
      aria-labelledby="handles-title"
      className="mx-auto flex max-w-6xl scroll-mt-20 flex-col gap-10 px-4 py-16 sm:px-6"
    >
      <div className="flex max-w-2xl flex-col gap-3">
        <Typography id="handles-title" variant="h2" as="h2">
          What it handles
        </Typography>
        <Typography tone="muted">
          A money product goes wrong in a few known ways. Here is what happens
          in each, from the first day.
        </Typography>
      </div>

      <dl className="border-b border-border">
        {HARD_PROBLEMS.map((item) => (
          <div
            key={item.problem}
            className="grid grid-cols-1 gap-x-10 gap-y-2 border-t border-border py-5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
          >
            <dt className="text-h4 text-fg">{item.problem}</dt>
            <dd className="flex flex-col gap-2">
              <p className="text-body-lg text-fg-muted">{item.answer}</p>
              <p className="flex flex-wrap gap-x-5 gap-y-1">
                {item.links.map((link) => (
                  <a
                    key={link.path}
                    href={inRepo(link.path)}
                    target="_blank"
                    rel="noreferrer"
                    className={linkClass}
                    // Links share a label, so each is named with its problem
                    aria-label={`${link.label}: ${item.problem}`}
                  >
                    {link.label}
                    <ArrowUpRight aria-hidden />
                  </a>
                ))}
              </p>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/**
 * Where the page turns to the reader who does read code: what it is
 * built with, the way to the repository, three rules as the database
 * holds them, and what is not built yet (Inventory.tsx). What works is
 * in the README, with its code and its docs.
 */
export function ForEngineers({
  offer = false,
}: {
  /** Whether to say that the author can build what is missing. */
  offer?: boolean
}) {
  return (
    <section
      id="engineers"
      aria-labelledby="engineers-title"
      className="mx-auto flex max-w-6xl scroll-mt-20 flex-col gap-10 px-4 py-16 sm:px-6"
    >
      <div className="flex max-w-2xl flex-col gap-3">
        <Typography id="engineers-title" variant="h2" as="h2">
          For engineers
        </Typography>
        <Typography tone="muted">
          Built with Next.js, React, TypeScript and Postgres.{' '}
          <a
            href={README_PATTERNS}
            target="_blank"
            rel="noreferrer"
            className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            The README has every pattern
          </a>
          , with its code and its docs. MIT licensed: clone it, rename{' '}
          {siteConfig.brand} and build your product on it.
        </Typography>
        <div className="flex flex-wrap gap-3">
          <Button asChild variant="outline">
            <a href={siteConfig.repoUrl} target="_blank" rel="noreferrer">
              View on GitHub
              <ArrowUpRight aria-hidden />
            </a>
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-5">
        <div className="flex max-w-2xl flex-col gap-2">
          <Typography variant="h3" as="h3">
            Held by the database, not only by the code
          </Typography>
          <Typography tone="muted">
            Three rules, and the lines of the first. Tests try to break each one
            against a real Postgres. The ledger guide also lists{' '}
            <a
              href={`${inRepo('docs/ledger.md')}#what-the-database-does-not-check`}
              target="_blank"
              rel="noreferrer"
              className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              what the database does not check
            </a>
            .
          </Typography>
        </div>
        <ul className="border-b border-border">
          {DATABASE_RULES.map((item) => (
            <li
              key={item.rule}
              className="grid grid-cols-1 gap-x-10 gap-y-3 border-t border-border py-5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
            >
              <div className="flex flex-col items-start gap-2">
                <p className="text-h4 text-fg">{item.rule}</p>
                <a
                  href={inRepo(item.file)}
                  target="_blank"
                  rel="noreferrer"
                  className={linkClass}
                >
                  {item.file.split('/').at(-1)}
                  <ArrowUpRight aria-hidden />
                </a>
              </div>
              {item.shown && (
                /* Long lines wrap, and a long name breaks, so a narrow phone never scrolls sideways */
                <pre className="rounded-control border border-border bg-surface p-4 font-mono text-caption leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-fg-muted">
                  <code>{item.code}</code>
                </pre>
              )}
            </li>
          ))}
        </ul>
      </div>

      <NotBuiltYet offer={offer} />
    </section>
  )
}
