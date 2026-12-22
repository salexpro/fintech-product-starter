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
    what: 'Onboarding for people and for businesses, deposits and withdrawals, conversion to a test stablecoin and share orders. Each move has a pending state the customer can see. The bank and the other vendors are simulated, each behind a port with a mock adapter.',
    link: {
      label: 'The flows',
      href: `${siteConfig.repoUrl}/tree/main/docs/flows`,
    },
  },
  {
    name: 'Ops console',
    what: 'Review queues, transfer timelines with their journal postings, the differences between the ledger and the bank, the outbox, the ledger and the audit log, for three staff roles: a reviewer, an admin and an auditor who only reads.',
    link: { label: 'The console', path: 'docs/ops.md' },
  },
  {
    name: 'Money core',
    what: 'Whole minor units and no floats. A double-entry ledger, idempotent writes, a transactional outbox with retries and an emergency stop, and an audit log that rejects edits and deletes.',
    link: { label: 'The ledger', path: 'docs/ledger.md' },
  },
  {
    name: 'API and integrations',
    what: 'Each route has one contract, and the OpenAPI document and the typed client are generated from it. API keys with scopes, a read-only partner API for transfers and events, and signed webhooks when a transfer ends.',
    link: { label: 'The guide', path: 'docs/integrations.md' },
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
 * The gaps to close before a launch with real money. The README lists
 * every gap under "Not built yet", and a test keeps these among them.
 */
export const NOT_BUILT: readonly Gap[] = [
  {
    gap: 'A business reporting a change after approval',
    detail:
      'It cannot report new owners or details, and one person signs in for it.',
    readme: 'A business reporting a change after approval',
  },
  {
    gap: 'The rest of the Travel Rule',
    detail:
      "An exchange that holds the address gets both names before a send. A send to a customer's own wallet, or one a person approves, can go without that. The sender's address, document number and date of birth are not collected.",
    readme: 'The rest of the Travel Rule',
  },
  {
    gap: 'Reconciliation with the custodian and the broker',
    detail: "Only the bank's statements are compared with the ledger.",
    readme: 'Reconciliation with the records of the custodian',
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
          The main parts.{' '}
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

/** What is not built: the gaps that matter most, and the way to all of them. */
export function NotBuiltYet() {
  return (
    <div id="next" className="flex scroll-mt-20 flex-col gap-5">
      <div className="flex max-w-2xl flex-col gap-2">
        <Typography variant="h3" as="h3">
          Not built yet
        </Typography>
        <Typography tone="muted">
          The gaps to look at first.{' '}
          <a
            href={README_GAPS}
            target="_blank"
            rel="noreferrer"
            className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            The README lists every one
          </a>
          .
        </Typography>
      </div>
      <ul className="border-b border-border">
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
