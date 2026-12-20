import { ArrowUpRight } from 'lucide-react'

import { Typography } from '@acme/ui'
import { siteConfig } from '~lib/site'

/** A file or a doc of the repository, as a link to it on its host. */
export const inRepo = (path: string) =>
  `${siteConfig.repoUrl}/blob/main/${path}`

export const linkClass =
  'inline-flex items-center gap-1 rounded-sm text-label text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4'

export interface WorkingPart {
  name: string
  /** What is built, in a few sentences an engineer can check. */
  what: string
  /** Where to read on: a path in the repository, or an address. */
  link: { label: string; path?: string; href?: string }
}

/**
 * What works today, one row an area. The patterns table of the README
 * has every part with its code and docs: this is the index of it.
 */
export const WORKS_TODAY: readonly WorkingPart[] = [
  {
    name: 'Product',
    what: 'Onboarding with identity checks, deposits and withdrawals, conversion to a test stablecoin and share orders. Each move has a pending state the customer can see, and screening can hold a withdrawal until a reviewer decides.',
    link: {
      label: 'The flows',
      href: `${siteConfig.repoUrl}/tree/main/docs/flows`,
    },
  },
  {
    name: 'Ops console',
    what: 'Review queues, transfer timelines with their journal postings, the outbox, the ledger and the audit log, for three staff roles: a reviewer, an admin and an auditor who only reads.',
    link: { label: 'The console', path: 'docs/ops.md' },
  },
  {
    name: 'Auth and API',
    what: 'Sign-in behind an adapter, on Better Auth, with adapters for Auth0 and Clerk started. Step-up grants live on the server and are spent with the write they unlock. A test calls every route as every role. Each route has one contract, and the OpenAPI document and the typed client are generated from it.',
    link: { label: 'The API', path: 'docs/api.md' },
  },
  {
    name: 'Integrations',
    what: 'API keys with scopes, shown once and stored as a hash. A read-only partner API for transfers and events. Signed webhooks when a transfer ends, retried on a schedule and sent only to public addresses, with their tries on record.',
    link: { label: 'The guide', path: 'docs/integrations.md' },
  },
  {
    name: 'Money core',
    what: 'Whole minor units and no floats. A double-entry ledger, idempotent writes, a transactional outbox with retries and an emergency stop, and an audit log that rejects edits and deletes.',
    link: { label: 'The ledger', path: 'docs/ledger.md' },
  },
  {
    name: 'Vendors',
    what: 'The bank, the identity check, screening, custody, the issuer, the broker and market data each sit behind a port the app owns, with a mock adapter to build against.',
    link: { label: 'Providers', path: 'docs/providers/README.md' },
  },
  {
    name: 'Foundation',
    what: 'Next.js 16, React 19 and TypeScript 6. Design tokens and a UI kit with a Storybook story for every state. Security headers, environment checks at boot, and package versions that wait 7 days before they install.',
    link: { label: 'Component library', href: siteConfig.storybookUrl },
  },
  {
    name: 'Tests and CI',
    what: 'Unit tests, integration tests against a real Postgres, end-to-end journeys with accessibility checks, a leak scan and a production build on every change.',
    link: {
      label: 'The checks',
      href: `${siteConfig.repoUrl}#the-checks-every-change-passes`,
    },
  },
]

export interface Gap {
  gap: string
  /** One more line, where the name alone would not say enough. */
  detail?: string
  /** How the README's list of gaps starts this one. A test checks it. */
  readme: string
}

/**
 * What is not built, as the README lists it under "Not built yet": the
 * same gaps, each in a line. A test keeps the two lists the same.
 */
export const NOT_BUILT: readonly Gap[] = [
  {
    gap: 'Onboarding for businesses',
    detail: 'Only people can apply.',
    readme: 'Onboarding for businesses',
  },
  {
    gap: 'The Travel Rule',
    detail:
      'A send of ACUSD carries no data about who sends it or who receives it.',
    readme: 'The Travel Rule',
  },
  {
    gap: 'Inbound webhooks',
    detail: 'Providers are polled for status, not called back.',
    readme: 'Inbound webhooks',
  },
  {
    gap: 'More for other systems',
    detail:
      'Webhooks and partner routes for anything but transfers, and a partner API that writes.',
    readme: 'Webhooks and partner routes for anything but transfers',
  },
  {
    gap: 'Passkeys, backup codes, password reset and email verification',
    readme: 'Passkeys, backup codes, password reset and email verification',
  },
  {
    gap: 'Reconciliation with outside records',
    detail:
      "The bank's, the custodian's and the broker's. Only the ledger's check against itself exists.",
    readme: 'Reconciliation with the records of the bank',
  },
  {
    gap: 'Tracing, metrics and alerts',
    detail: 'There are logs with a request id.',
    readme: 'Tracing, metrics and alerts',
  },
  {
    gap: 'Encryption of customer fields',
    detail: 'Such as bank account numbers.',
    readme: 'Encryption of customer fields',
  },
  {
    gap: 'Pruning of finished outbox rows',
    readme: 'Pruning of finished outbox rows',
  },
  {
    gap: 'A TigerBeetle ledger store',
    detail:
      'For a product that outgrows the Postgres ledger: many transfers, most of them through the same few accounts.',
    readme: 'A TigerBeetle ledger store',
  },
  {
    gap: 'An enforced content security policy',
    detail: 'It reports and does not block.',
    readme: 'An enforced content security policy',
  },
  {
    gap: "A second person's approval",
    detail: 'Before an ops action that moves money.',
    readme: "A second person's approval",
  },
  {
    gap: "A customer's page in the console",
    detail:
      "And search by a person's name or email. Staff find a record by its id or its reference.",
    readme: "A customer's page in the ops console",
  },
  {
    gap: 'Notes and attachments on a case',
    detail:
      'And a written reason for releasing a hold or approving an application.',
    readme: 'Notes and attachments on a case',
  },
  {
    gap: 'Assigning, escalating and freezing',
    detail:
      'Giving a case to a person, escalating it, and freezing an account or its funds.',
    readme: 'Assigning a case to a person',
  },
]

/** The README's own sections, for the links under the two lists. */
const README_PATTERNS = `${siteConfig.repoUrl}#the-patterns`
const README_GAPS = `${siteConfig.repoUrl}#not-built-yet`

/** What works today: an area in each row, and where to read on. */
export function WhatWorksToday() {
  return (
    <div id="today" className="flex scroll-mt-20 flex-col gap-5">
      <div className="flex max-w-2xl flex-col gap-2">
        <Typography variant="h3" as="h3">
          What works today
        </Typography>
        <Typography tone="muted">
          One row an area.{' '}
          <a
            href={README_PATTERNS}
            target="_blank"
            rel="noreferrer"
            className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            The README has every pattern
          </a>{' '}
          with its code and its docs.
        </Typography>
      </div>
      <dl className="border-b border-border">
        {WORKS_TODAY.map((part) => (
          <div
            key={part.name}
            className="grid grid-cols-1 gap-x-10 gap-y-1.5 border-t border-border py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]"
          >
            <dt className="text-body font-semibold text-fg">{part.name}</dt>
            <dd className="flex flex-col items-start gap-1.5">
              <p className="text-body-sm text-fg-muted">{part.what}</p>
              <a
                href={part.link.href ?? inRepo(part.link.path ?? '')}
                target="_blank"
                rel="noreferrer"
                className={linkClass}
              >
                {part.link.label}
                <ArrowUpRight aria-hidden />
              </a>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** What is not built: every gap the README lists, a line each. */
export function NotBuiltYet() {
  return (
    <div id="next" className="flex scroll-mt-20 flex-col gap-5">
      <div className="flex max-w-2xl flex-col gap-2">
        <Typography variant="h3" as="h3">
          Not built yet
        </Typography>
        <Typography tone="muted">
          Every gap, as{' '}
          <a
            href={README_GAPS}
            target="_blank"
            rel="noreferrer"
            className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            the README lists them
          </a>
          .
        </Typography>
      </div>
      <ul className="grid gap-x-10 border-b border-border sm:grid-cols-2">
        {NOT_BUILT.map((item) => (
          <li
            key={item.gap}
            className="border-t border-border py-3 text-body-sm text-fg-muted"
          >
            <span className="font-semibold text-fg">{item.gap}.</span>
            {item.detail && ` ${item.detail}`}
          </li>
        ))}
      </ul>
    </div>
  )
}
