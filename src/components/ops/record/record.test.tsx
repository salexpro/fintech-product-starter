import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '~lib/api/errors'

import { CustomerCard } from './CustomerCard'
import { Events } from './Events'
import { Fact, Facts } from './parts'
import { Postings } from './Postings'
import { RecordHeader, RecordLayout, RecordPage } from './RecordPage'

const ALL = {
  href: '/ops/transfers?view=all&customer=c-1',
  label: 'All their transfers',
}

/** A query of a record as useQuery answers it. */
const query = (over: object = {}) => ({
  data: undefined as { name: string } | undefined,
  error: null as unknown,
  isError: false,
  isPending: false,
  refetch: vi.fn(),
  ...over,
})

const problem = (status: number, detail: string) =>
  new ApiError(status, {
    type: 'about:blank',
    title: 'Problem',
    status,
    code: status === 404 ? 'NOT_FOUND' : 'INTERNAL',
    detail,
  } as ConstructorParameters<typeof ApiError>[1])

function show(state: ReturnType<typeof query>) {
  return render(
    <RecordPage
      back={{ href: '/ops/things', label: 'All things' }}
      noun="thing"
      query={state}
    >
      {(thing) => <p>{thing.name}</p>}
    </RecordPage>
  )
}

describe('RecordPage', () => {
  it('has the way back, and the record once it is there', () => {
    show(query({ data: { name: 'The thing' } }))
    expect(screen.getByRole('link', { name: 'All things' })).toHaveAttribute(
      'href',
      '/ops/things'
    )
    expect(screen.getByText('The thing')).toBeVisible()
  })

  it('says that it loads', () => {
    show(query({ isPending: true }))
    expect(screen.getByText('Loading the thing')).toBeInTheDocument()
  })

  it('says that there is no such record, with nothing to try again', () => {
    const error = problem(404, 'There is no thing with this id.')
    show(query({ isError: true, error }))
    expect(screen.getByText('There is no such thing')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('says why a record did not load, and loads it again when asked', async () => {
    const state = query({ isError: true, error: problem(500, 'Down.') })
    show(state)
    expect(screen.getByText('The thing did not load')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(state.refetch).toHaveBeenCalledOnce()
  })

  it('keeps a record that could not be loaded again, and says so', () => {
    const error = problem(500, 'Down.')
    show(query({ data: { name: 'The thing' }, isError: true, error }))
    expect(screen.getByText('The thing')).toBeVisible()
    expect(
      screen.getByText(/^This thing could not be loaded again\./)
    ).toBeVisible()
    expect(screen.queryByText('The thing did not load')).toBeNull()
  })
})

describe('RecordHeader', () => {
  it('names the customer in the title, as a link to their page', () => {
    render(
      <RecordHeader
        title="Withdrawal of $25.00"
        owner={{ id: 'c-1', name: 'Jordan Lee' }}
      />
    )
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Withdrawal of $25.00, Jordan Lee',
      })
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'Jordan Lee' })).toHaveAttribute(
      'href',
      '/ops/customers/c-1'
    )
  })
})

describe('RecordLayout', () => {
  it('is read in this order: what to do, the facts, the past', () => {
    const { container } = render(
      <RecordLayout aside={<p>facts</p>} past={<p>past</p>}>
        <p>to do</p>
      </RecordLayout>
    )
    expect(container).toHaveTextContent(/^to dofactspast$/)
  })
})

describe('Fact', () => {
  it('leaves its line out where the record has no value', () => {
    render(
      <Facts>
        <Fact label="Settled" at={null} />
        <Fact label="Memo">{null}</Fact>
        <Fact label="Empty">{''}</Fact>
        <Fact label="Attempts">{0}</Fact>
        <Fact label="Created" at="2026-03-02T09:00:00.000Z" />
      </Facts>
    )
    // Zero is a value
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(
      ['Attempts', 'Created']
    )
    expect(document.querySelector('time')).toHaveAttribute(
      'datetime',
      '2026-03-02T09:00:00.000Z'
    )
  })
})

describe('CustomerCard', () => {
  const customer = {
    id: '7c1f2a52-4c11-4f7e-9d0a-2a7e5c1d3b64',
    name: 'Mila Brandt',
    email: 'mila.brandt@example.org',
  }

  it('calls a business by its name, and says who applied', () => {
    render(
      <CustomerCard
        customer={{ ...customer, businessName: 'Example Freight GmbH' }}
        more={ALL}
      />
    )
    const card = screen.getByRole('region', { name: 'Customer' })
    expect(card).toHaveTextContent(/BusinessExample Freight GmbH/)
    expect(card).toHaveTextContent(/ApplicantMila Brandt/)
    // By name to their page, and on to more of what this page is about
    for (const [name, href] of [
      ['Example Freight GmbH', `/ops/customers/${customer.id}`],
      [ALL.label, ALL.href],
    ]) {
      expect(within(card).getByRole('link', { name })).toHaveAttribute(
        'href',
        href
      )
    }
  })

  it('marks an account that is not active, and an identity that is not verified', () => {
    const { rerender } = render(
      <CustomerCard
        customer={{ ...customer, status: 'restricted', verified: false }}
      />
    )
    for (const words of ['Frozen', 'Not verified']) {
      expect(screen.getByText(words)).toHaveClass('bg-warning-10')
    }
    rerender(
      <CustomerCard
        customer={{ ...customer, status: 'active', verified: true }}
      />
    )
    expect(screen.getByText('Active')).not.toHaveClass('bg-warning-10')
    expect(screen.getByText('Verified')).not.toHaveClass('bg-warning-10')
  })

  it('has no line for a name the reader is not told, and still leads to the customer', () => {
    render(<CustomerCard customer={{ ...customer, name: null, email: null }} />)
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(
      ['Customer id']
    )
    expect(
      screen.getByRole('link', { name: 'Open the customer' })
    ).toHaveAttribute('href', `/ops/customers/${customer.id}`)
  })
})

describe('the past of a record', () => {
  it('lets an amount wrap on a phone, where its column is narrower than it', () => {
    const line = {
      account: {
        code: 'cust:c-1',
        name: 'Customer',
        kind: 'customer',
        customerId: 'c-1',
      },
      bucket: { code: 'available', name: 'Available' },
      asset: 'ACUSD',
      amount: '100.000000',
      side: 'debit',
    } as const
    render(
      <Postings
        postings={[
          {
            id: 'j-1',
            kind: 'withdrawal.locked',
            reference: 't-1',
            postedAt: '2026-03-02T09:00:00.000Z',
            memo: null,
            reversesJournalId: null,
            entries: [line],
          },
        ]}
      />
    )
    // The test DOM has no layout, so this checks the class. The amounts
    // stood 15 px past their headings at 375 px
    expect(screen.getByText('100.00 ACUSD')).toHaveClass(
      'max-sm:whitespace-normal'
    )
  })

  it('says why there are no postings: nothing moved, or the role does not see them', () => {
    const { rerender } = render(<Postings postings={[]} />)
    expect(
      screen.getByText('It has moved no money in the ledger.')
    ).toBeVisible()
    rerender(<Postings postings={null} />)
    expect(
      screen.getByText('Your role does not read the ledger.')
    ).toBeVisible()
  })

  it('says why there are no events: none were left, or the role does not see them', () => {
    const { rerender } = render(<Events events={[]} />)
    expect(
      screen.getByText('It has left no work for the background.')
    ).toBeVisible()
    rerender(<Events events={null} />)
    expect(
      screen.getByText('Your role does not read the outbox.')
    ).toBeVisible()
  })
})
