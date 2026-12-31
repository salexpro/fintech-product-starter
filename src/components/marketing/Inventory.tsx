import { ChevronDown } from 'lucide-react'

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
        gap: 'Blocking after a true sanctions match',
        why: 'Staff freeze the account by hand. Nothing marks the money as blocked or files the report.',
        readme: 'Blocking after a true sanctions match',
      },
      {
        gap: 'Transaction monitoring',
        why: 'Each payment is checked by itself. Nothing looks for patterns across them, or reports them.',
        readme: 'Transaction monitoring and reports',
      },
      {
        gap: 'The rest of the Travel Rule',
        why: "The sender's address, document number and date of birth are missing, which the EU and US rules ask for.",
        readme: 'The rest of the Travel Rule',
      },
      {
        gap: 'A business that changes after approval',
        why: 'New owners have to be checked as the first ones were.',
        readme: 'A business reporting a change after approval',
      },
      {
        gap: 'Notes and files on a case',
        why: 'A decision has a reason from a list. An auditor wants the papers behind it too.',
        readme: 'Notes and attachments on a case',
      },
    ],
  },
  {
    title: 'Money',
    gaps: [
      {
        gap: 'The loss on a returned deposit',
        why: 'When the money was already spent, staff can end the case, but the ledger books no loss.',
        readme: 'Booking the loss when a returned deposit',
      },
      {
        gap: 'A return without a bank reference',
        why: 'The difference shows, and staff settle it outside the app.',
        readme: 'Booking the return of a transfer',
      },
      {
        gap: 'Matching with the custodian and the broker',
        why: "Only the bank's statements are compared with the ledger.",
        readme: 'Reconciliation with the records of the custodian',
      },
      {
        gap: 'Linking a bank account',
        why: 'Every customer has the same two made-up accounts, and nothing proves that one is theirs.',
        readme: 'Linking a bank account',
      },
      {
        gap: 'Dividends, stock splits and market hours',
        why: 'The simulated market never closes, and a split changes every price before it.',
        readme: 'Dividends, stock splits and market hours',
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
        gap: 'Webhooks from vendors',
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
        gap: 'An email address that is confirmed',
        why: 'Nobody has to prove that an address is theirs, and nobody can change it.',
        readme: 'Email verification',
      },
      {
        gap: 'A content security policy that blocks',
        why: 'Today it only reports, and only on the public pages.',
        readme: 'An enforced content security policy',
      },
      {
        gap: 'An outside security test',
        why: 'The people who built it are the only ones who have tried to break it.',
        readme: 'An outside security test',
      },
    ],
  },
  {
    title: 'Running it',
    gaps: [
      {
        gap: 'A practiced restore',
        why: 'A restored ledger forgets payouts the bank has made. There is a runbook, and nobody has drilled it.',
        readme: 'Backups, and a restore that was practiced',
      },
      {
        gap: 'Alerts on errors, and metrics',
        why: 'The team is told when money stops, not when pages fail. To find out why, they read logs.',
        readme: 'Alerts on errors, tracing and metrics',
      },
      {
        gap: 'Messages to customers',
        why: 'They see in the app that a payment is done or held. A mail comes only when somebody got back into their account.',
        readme: 'Messages to customers',
      },
      {
        gap: 'Assigning a case',
        why: 'Two people can work on the same case and not know it.',
        readme: 'Assigning a case to a person',
      },
      {
        gap: 'Cleaning up finished background work',
        why: 'The table of finished steps only grows.',
        readme: 'Pruning of finished outbox rows',
      },
    ],
  },
]

/** The README's own section, for the link to it. */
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
      {/* Closed, a group names its gaps. Open, it says why each one matters */}
      <div className="border-b border-border">
        {NOT_BUILT.map((group) => (
          <details key={group.title} className="group border-t border-border">
            <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 rounded-control py-4 outline-none focus-visible:ring-2 focus-visible:ring-ring md:grid-cols-[10rem_minmax(0,1fr)_auto] [&::-webkit-details-marker]:hidden">
              <h4 className="text-body font-semibold text-fg">{group.title}</h4>
              <span className="col-start-1 text-body-sm text-fg-muted group-open:hidden md:col-start-2 md:row-start-1 md:leading-6">
                {group.gaps.map(({ gap }) => gap).join('. ')}.
              </span>
              <ChevronDown
                aria-hidden
                className="col-start-2 row-start-1 mt-0.5 size-5 text-fg-subtle transition-transform group-open:rotate-180 md:col-start-3"
              />
            </summary>
            <ul className="flex flex-col gap-3 pb-6 md:pl-[11rem]">
              {group.gaps.map((item) => (
                <li key={item.gap} className="text-body-sm text-fg-muted">
                  <span className="font-semibold text-fg">{item.gap}.</span>{' '}
                  {item.why}
                </li>
              ))}
            </ul>
          </details>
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
