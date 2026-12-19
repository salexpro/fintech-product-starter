import { ArrowUpRight } from 'lucide-react'

import { Typography } from '@acme/ui'
import { siteConfig } from '~lib/site'

/** A file or a doc of the repository, as a link to it on its host. */
export const inRepo = (path: string) =>
  `${siteConfig.repoUrl}/blob/main/${path}`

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
    problem: 'A customer clicks twice, or a retry repeats the request',
    answer:
      'The work runs once. Every money write carries an idempotency key, the record keeps it under a unique index, and the ledger posts each journal once.',
    links: [
      {
        label: 'The decision',
        path: 'docs/adr/0005-four-layer-idempotency.md',
      },
    ],
  },
  {
    problem: 'A bug would take a balance below zero',
    answer:
      'Postgres refuses it. Balances move only through balanced journals, and the database rejects a customer balance below zero or a change to a posted entry, even from a query typed by hand.',
    links: [{ label: 'The ledger', path: 'docs/ledger.md' }],
  },
  {
    problem: 'A withdrawal looks wrong',
    answer:
      'Screening checks every withdrawal. A flagged one waits for a person in the ops console with its money locked, and the customer is told only that it is in review.',
    links: [
      { label: 'Screening holds', path: 'docs/flows/screening-holds.md' },
    ],
  },
  {
    problem: 'Someone else gets hold of a signed-in session',
    answer:
      'Withdrawals, new addresses and the riskier ops actions ask for a fresh code. The grant is kept on the server for one session and one scope, and a withdrawal spends it with the write.',
    links: [{ label: 'Step-up', path: 'docs/step-up.md' }],
  },
  {
    problem: 'The bank is down, or answers late',
    answer:
      'Follow-up work is saved in the same transaction as the change that causes it, then retried. When the tries run out it is parked for a person, with the money still set aside. Nothing is undone on a guess.',
    links: [
      { label: 'The decision', path: 'docs/adr/0006-postgres-outbox.md' },
      { label: 'The runbook', path: 'docs/runbooks/stuck-background-work.md' },
    ],
  },
  {
    problem: 'The API and its docs drift apart',
    answer:
      'Each route is built from one contract. The OpenAPI document and the typed client are generated from the contracts, and the build fails when they fall behind.',
    links: [
      {
        label: 'The decision',
        path: 'docs/adr/0010-openapi-from-zod-contracts.md',
      },
    ],
  },
  {
    problem: 'A vendor has to be replaced',
    answer:
      'Identity checks, screening, the bank, custody, the issuer and the broker sit behind ports, with a mock as the default. Sign-in sits behind an adapter.',
    links: [{ label: 'Providers', path: 'docs/providers/README.md' }],
  },
]

export interface DatabaseRule {
  /** What the database will not let happen. */
  rule: string
  /** The file the lines are from. A test checks they are still in it. */
  file: string
  code: string
}

export const DATABASE_RULES: readonly DatabaseRule[] = [
  {
    rule: 'A customer balance cannot go below zero',
    file: 'src/server/db/schema/ledger.ts',
    code: `check(
  'ledger_balances_customer_not_negative_check',
  sql\`\${table.accountKind} <> 'customer' or \${table.amount} >= 0\`
),`,
  },
  {
    rule: 'A journal that does not balance cannot commit',
    file: 'src/server/db/migrations/0002_ledger_guards.sql',
    code: `CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_journal_balanced();`,
  },
  {
    rule: 'A posted entry cannot be changed or deleted',
    file: 'src/server/db/migrations/0002_ledger_guards.sql',
    code: `CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();`,
  },
]

const linkClass =
  'inline-flex items-center gap-1 rounded-sm text-label text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4'

/**
 * The part of the landing page for someone who wants to know how the
 * thing is made, not how it looks: what goes wrong with money and what
 * stops it here, each with the place to read on, and three rules as
 * the database holds them, in the lines of the repository.
 */
export function HowItIsBuilt() {
  return (
    <section
      id="built"
      aria-labelledby="built-title"
      className="mx-auto flex max-w-6xl scroll-mt-20 flex-col gap-10 px-4 py-16 sm:px-6"
    >
      <div className="flex max-w-2xl flex-col gap-3">
        <Typography id="built-title" variant="h2" as="h2">
          How it is built
        </Typography>
        <Typography tone="muted">
          The screens are a plain base, made to be restyled with your brand.
          What is worth a close look is underneath: what goes wrong with money,
          and what stops it here.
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
              <p className="text-body text-fg-muted">{item.answer}</p>
              <p className="flex flex-wrap gap-x-5 gap-y-1">
                {item.links.map((link) => (
                  <a
                    key={link.path}
                    href={inRepo(link.path)}
                    target="_blank"
                    rel="noreferrer"
                    className={linkClass}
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

      <div className="flex flex-col gap-5">
        <div className="flex max-w-2xl flex-col gap-2">
          <Typography variant="h3" as="h3">
            Held by the database, whatever the app does
          </Typography>
          <Typography tone="muted">
            Three rules as they stand in the repository. Tests try to break each
            one against a real Postgres.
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
              {/* Long lines wrap, and a long name breaks, so a narrow phone never scrolls sideways */}
              <pre className="rounded-control border border-border bg-surface p-4 font-mono text-caption leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-fg-muted">
                <code>{item.code}</code>
              </pre>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
