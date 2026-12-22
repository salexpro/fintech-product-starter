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
      "The app can exchange both names with another provider. The sender's address, document number and date of birth are not collected, so it does not meet the EU or US rule yet.",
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

/** The README's own sections, for the links to them. */
export const README_PATTERNS = `${siteConfig.repoUrl}#the-patterns`
const README_GAPS = `${siteConfig.repoUrl}#not-built-yet`

/** What is not built: the gaps that matter most, and the way to all of them. */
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
          What a launch with real money still needs, besides real vendors in
          place of the simulated ones.{' '}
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
