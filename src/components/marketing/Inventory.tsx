import { Typography } from '@acme/ui'
import { siteConfig } from '~lib/site'

import { AUTHOR_ANCHOR } from './AuthorCard'

/** A file or a doc of the repository, as a link to it on its host. */
export const inRepo = (path: string) =>
  `${siteConfig.repoUrl}/blob/main/${path}`

export const linkClass =
  'inline-flex items-center gap-1 rounded-sm text-label text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4'

export interface Gap {
  gap: string
  /** Why it matters, or what is there instead, in one line. */
  why: string
  /** How the README's list of gaps starts this one. A test checks it. */
  readme: string
}

export interface GapGroup {
  title: string
  gaps: readonly Gap[]
}

/**
 * Every gap to close before a launch with real money, by the part of
 * the product it is in. The README lists the same ones under "Not built
 * yet", and a test keeps the two alike.
 */
export const NOT_BUILT: readonly GapGroup[] = [
  {
    title: 'Compliance',
    gaps: [
      {
        gap: 'The rest of the Travel Rule',
        why: "The sender's address, document number and date of birth are not collected, so it does not meet the EU or US rule yet.",
        readme: 'The rest of the Travel Rule',
      },
      {
        gap: 'A business that changes after approval',
        why: 'New owners have to be checked as the first ones were.',
        readme: 'A business reporting a change after approval',
      },
      {
        gap: 'Notes and written reasons on a case',
        why: 'An auditor asks why a hold was released, not only by whom.',
        readme: 'Notes and attachments on a case',
      },
    ],
  },
  {
    title: 'Money',
    gaps: [
      {
        gap: 'Matching with the custodian and the broker',
        why: "Only the bank's statements are compared with the ledger.",
        readme: 'Reconciliation with the records of the custodian',
      },
      {
        gap: 'A return without a bank reference',
        why: 'The difference shows, and staff settle it outside the app.',
        readme: 'Booking the return of a transfer',
      },
      {
        gap: 'Approval limits over time',
        why: 'A payment split into small parts stays under the limit.',
        readme: "Totals over time for a second person's approval",
      },
      {
        gap: 'TigerBeetle on a cluster',
        why: 'Every test runs on one replica, and no tool imports a live ledger.',
        readme: 'TigerBeetle on a cluster of replicas',
      },
    ],
  },
  {
    title: 'Integrations',
    gaps: [
      {
        gap: 'Vendors that call back',
        why: 'They are asked for the status instead, which is slower.',
        readme: 'Inbound webhooks',
      },
      {
        gap: 'A partner API that writes',
        why: 'It only reads, and only transfers send webhooks.',
        readme: 'Webhooks and partner routes for anything but transfers',
      },
    ],
  },
  {
    title: 'Security',
    gaps: [
      {
        gap: 'Encryption of customer fields',
        why: "Names, emails, wallet addresses and a business's owners can be read in a copy of the database.",
        readme: 'Encryption of customer fields',
      },
      {
        gap: 'A way back in after a lost phone',
        why: 'Backup codes, password reset and email verification.',
        readme: 'Backup codes, password reset, email verification',
      },
      {
        gap: 'A content security policy that blocks',
        why: 'Today it only reports, and only on the public pages.',
        readme: 'An enforced content security policy',
      },
    ],
  },
  {
    title: 'Daily work',
    gaps: [
      {
        gap: 'Tracing and metrics',
        why: 'Somebody is told when money stops. To find out why a page is slow, they have to read logs.',
        readme: 'Tracing and metrics',
      },
      {
        gap: 'Freezing an account, and assigning a case',
        why: 'The first thing staff reach for when an account is taken over.',
        readme: 'Assigning a case to a person',
      },
      {
        gap: "A customer's page for staff",
        why: 'They find a record by its id or reference, not by a name.',
        readme: "A customer's page in the ops console",
      },
      {
        gap: 'Cleaning up finished background work',
        why: 'The table of finished steps only grows.',
        readme: 'Pruning of finished outbox rows',
      },
    ],
  },
]

/** The README's own sections, for the links to them. */
export const README_PATTERNS = `${siteConfig.repoUrl}#the-patterns`
const README_GAPS = `${siteConfig.repoUrl}#not-built-yet`

/** What is not built, by the part of the product, and why each one matters. */
export function NotBuiltYet({
  offer = false,
}: {
  /** Whether to say that the author can build them, and where to ask. */
  offer?: boolean
}) {
  return (
    <div id="next" className="flex scroll-mt-20 flex-col gap-5">
      <div className="flex max-w-2xl flex-col gap-2">
        <Typography variant="h3" as="h3">
          Not built yet
        </Typography>
        <Typography tone="muted">
          What a launch with real money still needs, besides real vendors, and
          why each one matters.{' '}
          <a
            href={README_GAPS}
            target="_blank"
            rel="noreferrer"
            className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            The README has the details
          </a>
          .
        </Typography>
      </div>
      {/* Columns and not a grid, so a short group leaves no hole under it */}
      <div className="gap-x-12 md:columns-2">
        {NOT_BUILT.map((group) => (
          <div
            key={group.title}
            className="mb-8 break-inside-avoid border-t border-border pt-4"
          >
            <h4 className="text-label text-fg-subtle">{group.title}</h4>
            <ul className="mt-3 flex flex-col gap-3">
              {group.gaps.map((item) => (
                <li key={item.gap} className="text-body-sm text-fg-muted">
                  <span className="font-semibold text-fg">{item.gap}.</span>{' '}
                  {item.why}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {offer && (
        <Typography tone="muted">
          Need these for a real launch?{' '}
          <a
            href={`#${AUTHOR_ANCHOR}`}
            className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {siteConfig.author.name} can build them with you
          </a>
          .
        </Typography>
      )}
    </div>
  )
}
