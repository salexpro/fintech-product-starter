import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { StatusPill } from '../StatusPill'
import {
  DataTable,
  type DataTableColumn,
  type DataTableLinkProps,
  type DataTableProps,
} from './DataTable'

interface Transfer {
  id: string
  amount: string
  kind: string
  state: 'processing' | 'settled'
  reference: string
}

const rows: Transfer[] = [
  {
    id: 't1',
    amount: '120.00',
    kind: 'Deposit',
    state: 'settled',
    reference: 'ref-1',
  },
  {
    id: 't2',
    amount: '7.50',
    kind: 'Withdrawal',
    state: 'processing',
    reference: 'ref-2',
  },
  {
    id: 't3',
    amount: '1000.00',
    kind: 'Deposit',
    state: 'processing',
    reference: 'ref-3',
  },
]

const columns: DataTableColumn<Transfer>[] = [
  { id: 'kind', header: 'Kind', cell: (row) => row.kind },
  {
    id: 'amount',
    header: 'Amount',
    cell: (row) => `$${row.amount}`,
    numeric: true,
  },
  {
    id: 'state',
    header: 'State',
    cell: (row) => <StatusPill status={row.state} />,
  },
  {
    id: 'reference',
    header: 'Reference',
    cell: (row) => row.reference,
    hideOnSmall: true,
  },
]

function renderTable(props: Partial<DataTableProps<Transfer>> = {}) {
  return render(
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      caption="Transfers, the latest first"
      empty={{ title: 'No transfers yet' }}
      {...props}
    />
  )
}

describe('DataTable: the table', () => {
  it('names the table by its caption, and keeps the order it was given', () => {
    renderTable()
    const table = screen.getByRole('table', {
      name: 'Transfers, the latest first',
    })
    const bodyRows = within(table).getAllByRole('row').slice(1)
    expect(bodyRows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('$120.00'),
      expect.stringContaining('$7.50'),
      expect.stringContaining('$1000.00'),
    ])
  })

  it('has a header for every column, and none of them sorts', () => {
    renderTable()
    const headers = screen.getAllByRole('columnheader')
    expect(headers.map((header) => header.textContent)).toEqual([
      'Kind',
      'Amount',
      'State',
      'Reference',
    ])
    for (const header of headers) {
      expect(within(header).queryByRole('button')).toBeNull()
      expect(header).not.toHaveAttribute('aria-sort')
    }
  })

  it('makes the first cell of each row its header', () => {
    renderTable()
    expect(
      screen.getAllByRole('rowheader').map((cell) => cell.textContent)
    ).toEqual(['Deposit', 'Withdrawal', 'Deposit'])
  })

  it('aligns figures to the end with tabular digits', () => {
    renderTable()
    const amount = screen.getAllByRole('cell')[0]
    expect(amount).toHaveTextContent('$120.00')
    expect(amount).toHaveClass('tabular-nums', 'sm:text-right')
    expect(screen.getAllByRole('columnheader')[1]).toHaveClass('sm:text-right')
    expect(screen.getAllByRole('columnheader')[0]).toHaveClass('sm:text-left')
  })

  it('shows a visible caption when asked', () => {
    renderTable({ showCaption: true })
    const caption = screen.getByText('Transfers, the latest first')
    expect(caption).not.toHaveClass('sr-only')
  })

  it('can take focus by script, and stays out of the tab order', () => {
    renderTable({ id: 'transfers' })
    const table = screen.getByRole('table')
    expect(table).toHaveAttribute('id', 'transfers')
    expect(table).toHaveAttribute('tabindex', '-1')
  })
})

describe('DataTable: a row that leads somewhere', () => {
  const href = (row: Transfer) => `/ops/transfers/${row.id}`

  it('puts one real link in the first cell of each row', () => {
    renderTable({ rowHref: href })
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(rows.length)
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/ops/transfers/t1',
      '/ops/transfers/t2',
      '/ops/transfers/t3',
    ])
    for (const [index, link] of links.entries()) {
      expect(link.closest('[role="rowheader"]')).toBe(
        screen.getAllByRole('rowheader')[index]
      )
      // Nothing interactive inside the link
      expect(link.querySelector('a, button, input, select')).toBeNull()
    }
  })

  it('follows the link when the mouse clicks elsewhere on the row', async () => {
    renderTable({ rowHref: href })
    const link = screen.getAllByRole('link')[1]
    const followed = vi.fn((event: Event) => event.preventDefault())
    link.addEventListener('click', followed)

    await userEvent.click(screen.getByText('$7.50'))

    expect(followed).toHaveBeenCalledOnce()
  })

  it('passes Cmd and Ctrl along, so a new tab opens where the browser does that', async () => {
    renderTable({ rowHref: href })
    const link = screen.getAllByRole('link')[0]
    const followed = vi.fn((event: MouseEvent) => {
      event.preventDefault()
      return event.metaKey
    })
    link.addEventListener('click', followed)

    const user = userEvent.setup()
    await user.keyboard('{Meta>}')
    await user.click(screen.getByText('$120.00'))
    await user.keyboard('{/Meta}')

    expect(followed).toHaveReturnedWith(true)
  })

  it('still follows the link inside a container that takes focus, such as a tab panel', async () => {
    render(
      <div role="tabpanel" tabIndex={0} aria-label="Open">
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          rowHref={href}
          caption="Transfers"
          empty={{ title: 'No transfers yet' }}
        />
      </div>
    )
    const link = screen.getAllByRole('link')[2]
    const followed = vi.fn((event: Event) => event.preventDefault())
    link.addEventListener('click', followed)

    await userEvent.click(screen.getByText('$1000.00'))

    expect(followed).toHaveBeenCalledOnce()
  })

  it('leaves a click on a control inside the row to the control', async () => {
    const onPress = vi.fn()
    renderTable({
      rowHref: href,
      columns: [
        ...columns,
        {
          id: 'copy',
          header: 'Copy',
          cell: () => (
            <button type="button" onClick={onPress}>
              Copy
            </button>
          ),
        },
      ],
    })
    const link = screen.getAllByRole('link')[0]
    const followed = vi.fn((event: Event) => event.preventDefault())
    link.addEventListener('click', followed)

    await userEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0])

    expect(onPress).toHaveBeenCalledOnce()
    expect(followed).not.toHaveBeenCalled()
  })

  it('leaves a click that ends a text selection alone', async () => {
    renderTable({ rowHref: href })
    const link = screen.getAllByRole('link')[0]
    const followed = vi.fn((event: Event) => event.preventDefault())
    link.addEventListener('click', followed)
    const selection = vi
      .spyOn(window, 'getSelection')
      .mockReturnValue({ toString: () => 'ref-1' } as Selection)

    await userEvent.click(screen.getByText('$120.00'))

    expect(followed).not.toHaveBeenCalled()
    selection.mockRestore()
  })

  it('renders the link with the component it is given', () => {
    const RouterLink = ({ children, ...props }: DataTableLinkProps) => (
      <a {...props} data-router="">
        {children}
      </a>
    )
    renderTable({ rowHref: href, linkAs: RouterLink })
    const link = screen.getAllByRole('link')[0]
    expect(link).toHaveAttribute('data-router')
    expect(link).toHaveAttribute('data-row-link')
  })

  it('has no link and no pointer for rows that lead nowhere', () => {
    renderTable()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getAllByRole('row')[1]).not.toHaveClass('cursor-pointer')
  })
})

describe('DataTable: on a phone', () => {
  // The test DOM has no layout, so these check the classes that turn
  // each row into a card at 320 px instead of a table that scrolls
  it('shows each row as a block, and never scrolls sideways', () => {
    const { container } = renderTable()
    const table = screen.getByRole('table')
    expect(table).toHaveClass('block', 'sm:table', 'w-full')
    // On a phone nothing scrolls sideways. From the small breakpoint up
    // the table may, inside its card (the test further down)
    expect(container.innerHTML).not.toMatch(/(?<!sm:)overflow-x|min-w-(xl|\[)/)
    for (const row of screen.getAllByRole('row').slice(1)) {
      expect(row).toHaveClass('block', 'sm:table-row')
    }
  })

  it('labels each value with its column, for the eye only', () => {
    renderTable()
    const amount = screen.getAllByRole('cell')[0]
    const label = within(amount).getByText('Amount')
    expect(label).toHaveAttribute('aria-hidden', 'true')
    expect(label).toHaveClass('sm:hidden')
    expect(amount).toHaveClass('flex', 'justify-between', 'sm:table-cell')
  })

  it('keeps the column headers for screen readers', () => {
    renderTable()
    const head = screen.getAllByRole('rowgroup')[0]
    expect(head).toHaveClass('sr-only', 'sm:not-sr-only')
  })

  it('leaves out a column that only adds detail', () => {
    renderTable()
    const reference = screen
      .getAllByRole('cell')
      .find((cell) => cell.textContent?.includes('ref-1'))
    expect(reference).toHaveClass('hidden', 'sm:table-cell')
    expect(reference).not.toHaveClass('flex')
  })

  it('leaves out the header of that column too, so each cell keeps its own header', () => {
    renderTable()
    const headers = screen.getAllByRole('columnheader')
    const reference = headers.find(
      (header) => header.textContent === 'Reference'
    )
    expect(reference).toHaveClass('hidden', 'sm:table-cell')
    // The others stay, for a screen reader on a phone
    for (const header of headers.filter((header) => header !== reference)) {
      expect(header).not.toHaveClass('hidden')
    }
  })

  it('lets a long value with no spaces break', () => {
    renderTable()
    expect(screen.getAllByText('ref-1')[0]).toHaveClass(
      '[overflow-wrap:anywhere]'
    )
  })

  it('does not cut a word to make room in the table: a column keeps its longest word', () => {
    renderTable()
    // In a card on a phone anything may break. In the table, a cell
    // that may break anywhere counts as one letter wide, and the
    // browser then squeezes a column of words as hard as one of ids.
    for (const text of ['ref-1', '$120.00']) {
      expect(screen.getAllByText(text)[0]).toHaveClass(
        'sm:[overflow-wrap:break-word]'
      )
    }
    const first = screen.getAllByRole('rowheader')[0].firstElementChild
    expect(first).toHaveClass(
      '[overflow-wrap:anywhere]',
      'sm:[overflow-wrap:break-word]'
    )
  })

  it('scrolls inside its card when it is wider than it, so nothing is cut off', () => {
    renderTable()
    expect(screen.getByRole('table').parentElement).toHaveClass(
      'sm:overflow-x-auto'
    )
  })

  it('keeps a short value on one line in a wide table when its column asks for it', () => {
    renderTable({
      columns: [
        ...columns.slice(0, 1),
        {
          id: 'when',
          header: 'When',
          cell: () => 'Dec 20, 2026, 1:59 AM',
          nowrap: true,
        },
      ],
    })
    const [time] = screen.getAllByText('Dec 20, 2026, 1:59 AM')
    expect(time).toHaveClass('xl:whitespace-nowrap')
    // Only where the table is wide: narrower, it wraps at its spaces
    expect(time).not.toHaveClass('whitespace-nowrap')
  })

  it('keeps amounts, counts and times on one line in a wide table without being asked', () => {
    renderTable()
    // The numeric column
    expect(screen.getAllByText('$120.00')[0]).toHaveClass(
      'xl:whitespace-nowrap'
    )
    // A column of words wraps at its spaces, as before
    expect(screen.getAllByText('ref-1')[0]).not.toHaveClass(
      'xl:whitespace-nowrap'
    )
  })
})

describe('DataTable: loading, empty and error', () => {
  it('shows placeholders while the first page loads', () => {
    const { container } = renderTable({ rows: undefined, loading: true })
    expect(screen.queryByRole('table')).toBeNull()
    expect(container.firstElementChild).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Loading')).toHaveClass('sr-only')
  })

  it('says why the list is empty', () => {
    renderTable({
      rows: [],
      empty: {
        title: 'No transfers yet',
        description: 'Money that moves shows up here.',
      },
    })
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText('No transfers yet')).toBeVisible()
    expect(screen.getByText('Money that moves shows up here.')).toBeVisible()
  })

  it('reports an error as an alert, with a retry', async () => {
    const onRetry = vi.fn()
    renderTable({
      rows: undefined,
      error: { title: 'The transfers did not load', onRetry },
    })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The transfers did not load'
    )
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })
})
