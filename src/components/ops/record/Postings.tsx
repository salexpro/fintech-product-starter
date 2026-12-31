import { AmountDisplay, cn } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { amountDisplayOf } from '~components/ops/format'
import { journalKindWords } from '~domain/ledger/words'
import type { components } from '~lib/api/schema.gen'

import { MUTED, Section, When } from './parts'

type Posting = components['schemas']['LedgerPosting']
type Entry = Posting['entries'][number]

const HEADINGS = ['Account', 'Debit', 'Credit'] as const

/** The accounts of a customer are all called the same in the books. */
const accountOf = ({ account }: Entry) =>
  account.customerId ? 'The customer' : account.name

function Lines({ posting, first }: { posting: Posting; first: boolean }) {
  return (
    <table
      aria-label={`The lines of ${journalKindWords(posting.kind).toLowerCase()}`}
      className="w-full table-fixed border-collapse text-body-sm"
    >
      <thead>
        <tr>
          {HEADINGS.map((heading, index) => (
            <th
              key={heading}
              scope="col"
              className={cn(
                'text-caption font-medium text-fg-muted',
                index === 0 ? 'text-left' : 'w-[30%] text-right sm:w-36',
                first && 'pb-1'
              )}
            >
              {/* Every journal has the same columns: they are named once to
                  look at, and in each table for a screen reader */}
              <span className={cn(!first && 'sr-only')}>{heading}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {posting.entries.map((entry, index) => {
          const amount = (
            <AmountDisplay
              value={entry.amount}
              {...amountDisplayOf(entry.asset)}
              // On a phone the code goes under a number it has no room behind
              className="max-sm:whitespace-normal"
            />
          )
          return (
            // The lines of a journal are never changed, and never move
            <tr key={index} className="align-baseline">
              <td className="py-1 pr-3 text-fg">
                {accountOf(entry)}{' '}
                <span className="text-fg-muted max-sm:block sm:ml-1">
                  {entry.bucket.name}
                </span>
              </td>
              <td className="py-1 text-right text-fg">
                {entry.side === 'debit' && amount}
              </td>
              <td className="py-1 text-right text-fg">
                {entry.side === 'credit' && amount}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/**
 * What the record did to the ledger: its journals, oldest first, each with
 * its lines, debits first. Null for a role that does not read the ledger.
 */
export function Postings({
  postings,
}: {
  postings: readonly Posting[] | null
}) {
  if (postings === null || postings.length === 0) {
    return (
      <Section title="Postings">
        <p className={MUTED}>
          {postings === null
            ? 'Your role does not read the ledger.'
            : 'It has moved no money in the ledger.'}
        </p>
      </Section>
    )
  }
  return (
    <Section title="Postings" flush>
      <ol className="flex flex-col divide-y divide-border">
        {postings.map((posting, index) => (
          <li key={posting.id} className="flex flex-col gap-2 px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <h3 className="text-label text-fg">
                <Link
                  href={`/ops/ledger/${posting.id}`}
                  className="rounded-control underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {journalKindWords(posting.kind)}
                </Link>
              </h3>
              <span className="text-caption text-fg-muted">
                {posting.reversesJournalId && 'Undoes an earlier journal. '}
                <When at={posting.postedAt} />
              </span>
            </div>
            <Lines posting={posting} first={index === 0} />
          </li>
        ))}
      </ol>
    </Section>
  )
}
