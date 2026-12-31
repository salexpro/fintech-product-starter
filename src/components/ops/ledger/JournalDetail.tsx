'use client'

import { useQuery } from '@tanstack/react-query'

import {
  AmountDisplay,
  DataTable,
  ShortId,
  type DataTableAmount,
  type DataTableColumn,
} from '@acme/ui'
import { amountDisplayOf } from '~components/ops/format'
import { customerHref, RowLink } from '~components/ops/list-parts'
import {
  Fact,
  Facts,
  InWords,
  MoreLink,
  Section,
} from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { journalKindWords } from '~domain/ledger/words'

import { journalQueryOptions, type Journal } from './ledger-query'

type Entry = Journal['entries'][number]

const amountOf = ({ amount, asset }: Entry): DataTableAmount => ({
  value: amount,
  ...amountDisplayOf(asset),
})

const accountHref = (code: string) =>
  `/ops/ledger?account=${encodeURIComponent(code)}`

const entryColumns: DataTableColumn<Entry>[] = [
  {
    id: 'account',
    header: 'Account',
    width: '12rem',
    nowrap: false,
    cell: (entry) => entry.account.name,
  },
  {
    id: 'code',
    header: 'Code',
    width: '9.5rem',
    cell: ({ account }) => (
      <ShortId value={account.code} label="account code" />
    ),
  },
  {
    id: 'bucket',
    header: 'Bucket',
    width: '9rem',
    onSmall: 'line',
    cell: (entry) => entry.bucket.name,
  },
  {
    id: 'debit',
    header: 'Debit',
    width: '10rem',
    unit: 'ACUSD',
    amount: (entry) => (entry.side === 'debit' ? amountOf(entry) : null),
  },
  {
    id: 'credit',
    header: 'Credit',
    width: '10rem',
    unit: 'ACUSD',
    amount: (entry) => (entry.side === 'credit' ? amountOf(entry) : null),
  },
]

/**
 * The amount of the journal, where it has one: when every entry is of the
 * same amount. A fill with a fee, or a conversion, has more than one.
 */
function amountOfJournal({ entries }: Journal): Entry | null {
  const [first] = entries
  return first &&
    entries.every(
      ({ amount, asset }) => amount === first.amount && asset === first.asset
    )
    ? first
    : null
}

/** The customers whose accounts it moved: one, or none. */
const customersOf = ({ entries }: Journal): string[] => [
  ...new Set(entries.flatMap(({ account }) => account.customerId ?? [])),
]

function JournalView({ journal }: { journal: Journal }) {
  const one = amountOfJournal(journal)
  return (
    <>
      <RecordHeader
        title={
          <>
            {journalKindWords(journal.kind)}
            {one && (
              <>
                , <AmountDisplay {...amountOf(one)} />
              </>
            )}
          </>
        }
      >
        A journal is never changed. One that was wrong is undone by another.
      </RecordHeader>
      <RecordLayout
        aside={
          <Section title="Journal">
            <Facts>
              <Fact label="Kind">
                <InWords
                  words={journalKindWords(journal.kind)}
                  code={journal.kind}
                />
              </Fact>
              <Fact label="Posted" at={journal.postedAt} />
              <Fact label="Memo">{journal.memo}</Fact>
              <Fact label="Journal id">
                <ShortId value={journal.id} label="journal id" />
              </Fact>
              <Fact label="Reference">
                <ShortId value={journal.reference} label="reference" />
              </Fact>
            </Facts>
            <MoreLink
              href={`/ops/ledger?reference=${encodeURIComponent(journal.reference)}`}
            >
              Every journal of this record
            </MoreLink>
            {customersOf(journal).map((id) => (
              <MoreLink key={id} href={customerHref(id)}>
                Open the customer
              </MoreLink>
            ))}
            {journal.reversesJournalId && (
              <MoreLink href={`/ops/ledger/${journal.reversesJournalId}`}>
                The journal it undoes
              </MoreLink>
            )}
            {journal.reversedBy && (
              <MoreLink href={`/ops/ledger/${journal.reversedBy}`}>
                The journal that undid it
              </MoreLink>
            )}
          </Section>
        }
      >
        <Section title="Entries" flush>
          <DataTable
            columns={entryColumns}
            rows={journal.entries}
            rowKey={(entry) =>
              `${entry.account.code}:${entry.asset}:${entry.bucket.code}`
            }
            rowHref={(entry) => accountHref(entry.account.code)}
            linkAs={RowLink}
            caption="Entries, debits first. Each links to the journals of its account."
            empty={{ title: 'No entries' }}
            minHeight={0}
          />
        </Section>
      </RecordLayout>
    </>
  )
}

/**
 * One journal of the ledger: what happened, to which record, and its
 * entries with each account and bucket in words. It only reads.
 */
export function JournalDetail({ journalId }: { journalId: string }) {
  const journal = useQuery(journalQueryOptions(journalId))
  return (
    <RecordPage
      back={{ href: '/ops/ledger', label: 'The ledger' }}
      noun="journal"
      query={journal}
    >
      {(data) => <JournalView journal={data} />}
    </RecordPage>
  )
}
