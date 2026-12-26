import { ArrowUpRight, Bell, EyeOff } from 'lucide-react'

import { Badge } from '@acme/ui'
import { messageText } from '~domain/alerts/words'
import { siteConfig } from '~lib/site'

import { IconTile } from './IconTile'
import { inRepo, linkClass } from './Inventory'

/** The one thing that goes wrong without a sign, and what the app does. */
export const NOBODY_NOTICES = {
  problem: 'Payments stop and nobody notices',
  answer:
    'Nothing fails. The money just stops coming. The app knows what is usual at this hour, and writes to your team.',
  path: 'docs/alerts.md',
} as const

/** The message as it leaves the app, by the code that writes it. */
const [HEAD, ...REST] = messageText({
  kind: 'opened',
  problem: {
    check: 'flow_quiet',
    subject: 'bank_deposits',
    since: new Date('2026-03-04T09:12:00Z'),
    facts: { hours: 1, before: [23, 19, 26, 21] },
  },
  openedAt: new Date('2026-03-04T10:50:00Z'),
  now: new Date('2026-03-04T10:50:00Z'),
  isTaken: false,
  link: '',
})
  .trim()
  .split('\n')

/**
 * The last of the cards in "What it handles", as wide as all of them: the
 * words on one side, and on the other what the team reads in its chat. It is
 * an item of that list.
 */
export function NobodyNotices() {
  const { answer, path, problem } = NOBODY_NOTICES
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-3 rounded-card border border-border bg-surface p-6 shadow-card sm:col-span-2 lg:col-span-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] lg:grid-rows-[auto_1fr]">
      <dt className="flex flex-col items-start gap-4 text-h4 text-fg">
        {/* Pictures of the moment, not a part of the term's name */}
        <span className="flex w-full items-center justify-between gap-3">
          <IconTile>
            <EyeOff />
          </IconTile>
          <Badge tone="danger" aria-hidden>
            Alert
          </Badge>
        </span>
        {problem}
      </dt>
      <dd className="flex flex-col items-start justify-between gap-4 lg:row-start-2">
        <p className="text-body text-fg-muted">{answer}</p>
        <a
          href={inRepo(path)}
          target="_blank"
          rel="noreferrer"
          className={linkClass}
          // The links share a label, so each is named with its problem
          aria-label={`How it works: ${problem}`}
        >
          How it works
          <ArrowUpRight aria-hidden />
        </a>
      </dd>
      <dd className="mt-2 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0">
        <figure className="flex h-full gap-3 rounded-control border border-border bg-canvas p-4 sm:p-5">
          <span
            aria-hidden
            className="grid size-9 shrink-0 place-items-center rounded-control bg-danger-10 text-danger-100"
          >
            <Bell className="size-5" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <figcaption className="text-body-sm text-fg-subtle">
              <span className="font-semibold text-fg">
                {siteConfig.brand} alerts
              </span>{' '}
              10:50
            </figcaption>
            <p className="text-body-sm text-fg">{HEAD}</p>
            {REST.map((line) => (
              <p key={line} className="text-body-sm text-fg-muted">
                {line}
              </p>
            ))}
          </div>
        </figure>
      </dd>
    </div>
  )
}
