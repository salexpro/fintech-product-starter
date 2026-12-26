import { Fragment, type ComponentProps, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Coins,
  Database,
  FileDiff,
  Fingerprint,
  Hourglass,
  IdCard,
  KeyRound,
  Landmark,
  MousePointerClick,
  Repeat,
  Scale,
  ShieldAlert,
  Undo2,
} from 'lucide-react'

import { Badge, Button, Typography } from '@acme/ui'
import { siteConfig } from '~lib/site'

import { inRepo, linkClass, NotBuiltYet } from './Inventory'
import { IconTile } from './IconTile'
import { NobodyNotices } from './NobodyNotices'

export { inRepo }

export interface HardProblem {
  icon: ReactNode
  /** What goes wrong, as someone who runs a money product says it. */
  problem: string
  /** What happens here, in a line or two: a first visit scans, and does not read. */
  answer: string
  /** What a screen of the product would say in that moment, in short. */
  shows: { label: string; tone: ComponentProps<typeof Badge>['tone'] }
  /** Where to read on: a path in the repository. A test checks it. */
  path: string
}

export const HARD_PROBLEMS: readonly HardProblem[] = [
  {
    icon: <IdCard />,
    problem: "You don't know who is signing up",
    answer: 'People and businesses are checked before they can move money.',
    shows: { label: 'Being checked', tone: 'neutral' },
    path: 'docs/flows/onboarding.md',
  },
  {
    icon: <MousePointerClick />,
    problem: 'A customer clicks twice',
    answer: 'The money moves once.',
    shows: { label: 'Completed', tone: 'success' },
    path: 'docs/adr/0005-four-layer-idempotency.md',
  },
  {
    icon: <Landmark />,
    problem: 'The bank is down',
    answer:
      'The payment waits and tries again. Nothing shows as paid on a guess.',
    shows: { label: 'Processing', tone: 'info' },
    path: 'docs/adr/0006-postgres-outbox.md',
  },
  {
    icon: <ShieldAlert />,
    problem: 'A withdrawal looks wrong',
    answer: 'It stops until someone on your team decides.',
    shows: { label: 'In review', tone: 'warning' },
    path: 'docs/flows/screening-holds.md',
  },
  {
    icon: <Fingerprint />,
    problem: 'Someone gets into an account',
    answer: 'Money needs a fresh code to leave. One press freezes the account.',
    shows: { label: 'Frozen', tone: 'warning' },
    path: 'docs/flows/account-freeze.md',
  },
  {
    icon: <Scale />,
    problem: "Your books don't match the bank's",
    answer: 'You see each difference, how much it is, and what to do next.',
    shows: { label: '2 differences', tone: 'warning' },
    path: 'docs/reconciliation.md',
  },
]

export interface Decision {
  icon: ReactNode
  /** The moment it is about, as it happens in a live product. */
  title: string
  /** The answer that looks right, and how it goes wrong. */
  easy: string
  /** What happens here instead. */
  here: string
  /** The decision record or the guide. A test checks it is there, with its heading. */
  path: string
}

/** The choice that shapes all the others, in a wide card of its own. */
export const LEDGER_DECISION = {
  title: 'Postgres or TigerBeetle for the ledger',
  why: [
    'Postgres is the default: a money move commits together with its record, its state change and any next step.',
    'TigerBeetle is for volumes where row locks on a few busy accounts become the limit. You choose one, before you go live. Every money flow is tested with either.',
    'TigerBeetle only keeps the money. Customers and records stay in Postgres, so each payment is written to both. The tests crash the app between the two writes and check that no money is lost or paid twice.',
  ],
  choose: 'docs/adr/0013-ledger-store.md',
  guide: 'docs/ledger-tigerbeetle.md',
} as const

export const DECISIONS: readonly Decision[] = [
  {
    icon: <Hourglass />,
    title: 'The bank never answers',
    easy: 'Give the money back. If the bank did pay, you have paid twice.',
    here: 'The payout is sent again under the same key. If that fails too, the money stays locked until a person asks the bank.',
    path: 'docs/flows/withdrawal.md#the-retry-lane',
  },
  {
    icon: <Undo2 />,
    title: 'A deposit comes back weeks later',
    easy: 'Call it done when it lands. A bank can still take it back for weeks.',
    here: 'The app keeps asking the bank for 60 days. If the money is already spent when it goes back, a person decides.',
    path: 'docs/flows/deposit.md#the-return-window',
  },
  {
    icon: <Repeat />,
    title: 'The same request comes twice',
    easy: 'Look for a copy first. Two that arrive together both find none.',
    here: 'A unique index decides, with three more layers around it. A test sends 20 at once, and one transfer comes out.',
    path: 'docs/adr/0005-four-layer-idempotency.md',
  },
  {
    icon: <KeyRound />,
    title: 'A thief has an open session',
    easy: 'Ask for a code at sign-in. An open session is already past it.',
    here: 'Each withdrawal needs its own fresh code or passkey, used up in the transaction that creates the withdrawal.',
    path: 'docs/adr/0009-step-up-grants-on-the-server.md',
  },
  {
    icon: <Coins />,
    title: 'Coins leave for another exchange',
    easy: 'Send first and report later. A send on a chain cannot be called back.',
    here: 'The payout waits for a record of who pays whom and checks it again. This is part of the Travel Rule, not all of it yet.',
    path: 'docs/adr/0019-the-travel-rule-before-the-payout.md',
  },
  {
    icon: <FileDiff />,
    title: "The bank's statement disagrees",
    easy: 'Match by amount and date. Two customers can pay the same amount on one day.',
    here: 'Only an exact reference and amount match. The rest stays listed with its amount until it matches or staff explain it.',
    path: 'docs/adr/0018-bank-reconciliation.md',
  },
]

export interface DatabaseRule {
  /** What the database refuses. */
  rule: string
  /** The file the lines are from. A test checks they are still in it. */
  file: string
  code: string
  /** The one whose lines the page shows. The others link to their file. */
  shown?: boolean
}

export const DATABASE_RULES: readonly DatabaseRule[] = [
  {
    rule: 'a journal that does not balance',
    file: 'src/server/db/migrations/0002_ledger_guards.sql',
    shown: true,
    code: `CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_journal_balanced();`,
  },
  {
    rule: 'a customer balance below zero',
    file: 'src/server/db/schema/ledger.ts',
    code: `check(
  'ledger_balances_customer_not_negative_check',
  sql\`\${table.accountKind} <> 'customer' or \${table.amount} >= 0\`
),`,
  },
  {
    rule: 'a change to a posted entry',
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
          in each.
        </Typography>
      </div>

      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {HARD_PROBLEMS.map((item) => (
          <div
            key={item.problem}
            className="flex flex-col gap-3 rounded-card border border-border bg-surface p-6 shadow-card"
          >
            <dt className="flex flex-col items-start gap-4 text-h4 text-fg">
              {/* Pictures of the moment, not a part of the term's name */}
              <span className="flex w-full items-center justify-between gap-3">
                <IconTile>{item.icon}</IconTile>
                <Badge tone={item.shows.tone} aria-hidden>
                  {item.shows.label}
                </Badge>
              </span>
              {item.problem}
            </dt>
            <dd className="flex grow flex-col items-start justify-between gap-4">
              <p className="text-body text-fg-muted">{item.answer}</p>
              <a
                href={inRepo(item.path)}
                target="_blank"
                rel="noreferrer"
                className={linkClass}
                // The links share a label, so each is named with its problem
                aria-label={`How it works: ${item.problem}`}
              >
                How it works
                <ArrowUpRight aria-hidden />
              </a>
            </dd>
          </div>
        ))}
        <NobodyNotices />
      </dl>
    </section>
  )
}

const textLink =
  'rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring'

/** The ledger's card: the choice on one side, a rule the database holds on the other. */
function LedgerCard() {
  const shown = DATABASE_RULES.find((item) => item.shown)!
  const others = DATABASE_RULES.filter((item) => !item.shown)
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 rounded-card border border-brand/50 bg-surface p-6 shadow-card sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-10">
      <div className="flex flex-col items-start gap-4">
        <IconTile>
          <Database />
        </IconTile>
        <Typography variant="h3" as="h3">
          {LEDGER_DECISION.title}
        </Typography>
        {LEDGER_DECISION.why.map((paragraph) => (
          <Typography key={paragraph} tone="muted">
            {paragraph}
          </Typography>
        ))}
        <div className="mt-auto flex flex-wrap gap-x-6 gap-y-2 pt-2">
          <a
            href={inRepo(LEDGER_DECISION.choose)}
            target="_blank"
            rel="noreferrer"
            className={linkClass}
          >
            How to choose
            <ArrowUpRight aria-hidden />
          </a>
          <a
            href={inRepo(LEDGER_DECISION.guide)}
            target="_blank"
            rel="noreferrer"
            className={linkClass}
          >
            The TigerBeetle guide
            <ArrowUpRight aria-hidden />
          </a>
        </div>
      </div>
      <div className="flex flex-col gap-3">
        <p className="text-body-sm font-semibold text-fg">
          Postgres itself refuses{' '}
          <a
            href={inRepo(shown.file)}
            target="_blank"
            rel="noreferrer"
            className={textLink}
          >
            {shown.rule}
          </a>
          :
        </p>
        {/* Long lines wrap, and a long name breaks, so a narrow phone never scrolls sideways */}
        <pre className="rounded-control border border-border bg-canvas p-4 font-mono text-caption leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-fg-muted">
          <code>{shown.code}</code>
        </pre>
        <p className="text-body-sm text-fg-muted">
          It also refuses{' '}
          {others.map((item, index) => (
            <Fragment key={item.rule}>
              {index > 0 && ' and '}
              <a
                href={inRepo(item.file)}
                target="_blank"
                rel="noreferrer"
                className={textLink}
              >
                {item.rule}
              </a>
            </Fragment>
          ))}
          . The ledger guide lists{' '}
          <a
            href={`${inRepo('docs/ledger.md')}#what-the-database-does-not-check`}
            target="_blank"
            rel="noreferrer"
            className={textLink}
          >
            what the database does not check
          </a>
          .
        </p>
      </div>
    </div>
  )
}

export interface FileToRead {
  /** The name as the page shows it. */
  name: string
  path: string
  /** What to look at in it, in a line. */
  what: string
}

/**
 * The way into the code for someone with ten minutes, in the order to read
 * it. The README has the same files in the same order, and a test keeps the
 * two alike.
 */
export const READ_FIRST: readonly FileToRead[] = [
  {
    name: '0002_ledger_guards.sql',
    path: 'src/server/db/migrations/0002_ledger_guards.sql',
    what: 'What Postgres itself refuses, whatever the code above it does.',
  },
  {
    name: 'transfers/create.ts',
    path: 'src/server/transfers/create.ts',
    what: 'A transfer, its money, its audit row and its next step, all in one transaction.',
  },
  {
    name: 'outbox/drain.ts',
    path: 'src/server/outbox/drain.ts',
    what: 'How workers share the work without doing any of it twice, and what happens when one dies.',
  },
  {
    name: 'alerts/quiet.ts',
    path: 'src/domain/alerts/quiet.ts',
    what: 'How the app notices that payments have stopped, when nothing has failed.',
  },
  {
    name: 'ledger-store.ts',
    path: 'test/contracts/ledger-store.ts',
    what: 'One list of tests that both ledgers have to pass: replays, races and a random run.',
  },
]

/** The files to read first, and what else the repository has. */
function ReadFirst() {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <Typography variant="h3" as="h3">
          Got ten minutes? Check these five files
        </Typography>
        <ol className="flex flex-col">
          {READ_FIRST.map((file, index) => (
            <li
              key={file.path}
              className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 gap-y-1 border-t border-border py-3 sm:grid-cols-[1.75rem_13rem_minmax(0,1fr)]"
            >
              <span
                aria-hidden
                className="text-body-sm text-fg-subtle tabular-nums"
              >
                {index + 1}
              </span>
              <a
                href={inRepo(file.path)}
                target="_blank"
                rel="noreferrer"
                className={`${textLink} justify-self-start font-mono text-caption leading-6 [overflow-wrap:anywhere]`}
              >
                {file.name}
              </a>
              <span className="col-start-2 text-body-sm text-fg-muted sm:col-start-3">
                {file.what}
              </span>
            </li>
          ))}
        </ol>
      </div>
      <div className="flex flex-col items-start gap-4">
        <Typography variant="h3" as="h3">
          The rest
        </Typography>
        <Typography tone="muted">
          <a
            href={inRepo('docs/patterns.md')}
            target="_blank"
            rel="noreferrer"
            className={textLink}
          >
            Every pattern is in one table
          </a>
          , with its code and its docs. The bank, identity checks and nine more
          vendors sit behind interfaces, so you can bring your own. Unit tests,
          tests against a real Postgres and browser tests run on every pull
          request.
        </Typography>
        <Typography tone="muted">
          MIT licensed: clone it, rename {siteConfig.brand} and build your
          product on it.
        </Typography>
        <Button asChild variant="outline">
          <a href={siteConfig.repoUrl} target="_blank" rel="noreferrer">
            View on GitHub
            <ArrowUpRight aria-hidden />
          </a>
        </Button>
      </div>
    </div>
  )
}

/**
 * Where the page turns to the reader who does read code: the decisions
 * behind the product, each with the easy answer and how that fails,
 * then the files to read first and what is not built yet (Inventory.tsx).
 * The ledger comes first, as the choice that shapes the rest. What works is
 * in docs/patterns.md, with its code and its docs.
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
          First the choice of ledger. Then six problems where the easy answer
          looks right and fails later, and what this does instead. Built with
          Next.js, React, TypeScript, Postgres, Drizzle and Better Auth.
        </Typography>
      </div>

      <div className="flex flex-col gap-4">
        <LedgerCard />
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {DECISIONS.map((item) => (
            <div
              key={item.title}
              className="flex flex-col gap-3 rounded-card border border-border bg-surface p-6 shadow-card"
            >
              <dt className="flex flex-col items-start gap-4 text-h4 text-fg">
                <IconTile>{item.icon}</IconTile>
                {item.title}
              </dt>
              <dd className="flex grow flex-col items-start justify-between gap-4">
                <div className="flex flex-col gap-3 text-body text-fg-muted">
                  <p>
                    <span className="font-semibold text-fg">The easy way:</span>{' '}
                    {item.easy}
                  </p>
                  <p>
                    <span className="font-semibold text-brand-fg">Here:</span>{' '}
                    {item.here}
                  </p>
                </div>
                <a
                  href={inRepo(item.path)}
                  target="_blank"
                  rel="noreferrer"
                  className={linkClass}
                  // The links share a label, so each is named with its moment
                  aria-label={`The details: ${item.title}`}
                >
                  The details
                  <ArrowUpRight aria-hidden />
                </a>
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <ReadFirst />

      <NotBuiltYet offer={offer} />
    </section>
  )
}
