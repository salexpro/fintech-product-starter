import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { StatusPill } from '../StatusPill'
import {
  DataTable,
  type DataTableAmount,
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
  it('shows each row as a card, and never scrolls sideways', () => {
    const { container } = renderTable()
    const table = screen.getByRole('table')
    expect(table).toHaveClass('block', 'sm:table', 'w-full')
    // On a phone nothing scrolls sideways. From the small breakpoint up
    // the table may, inside its card (the test further down)
    expect(container.innerHTML).not.toMatch(/(?<!sm:)overflow-x|min-w-(xl|\[)/)
    for (const row of screen.getAllByRole('row').slice(1)) {
      expect(row).toHaveClass('flex', 'flex-wrap', 'sm:table-row')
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
    for (const text of ['Deposit', 'ref-1', '$120.00']) {
      expect(screen.getAllByText(text)[0]).toHaveClass(
        '[overflow-wrap:anywhere]',
        'sm:[overflow-wrap:break-word]'
      )
    }
  })

  it('scrolls inside its card when it is wider than it, so nothing is cut off', () => {
    renderTable()
    expect(screen.getByRole('table').parentElement).toHaveClass(
      'sm:overflow-x-auto'
    )
  })

  it('leaves out the line of a value that is not there, and keeps its cell for a screen reader', () => {
    renderTable({
      columns: [
        columns[0],
        { id: 'why', header: 'Why', cell: (row) => row.id === 't2' && 'Late' },
        columns[3],
      ],
    })
    const [, first, second] = screen.getAllByRole('row')
    // As many cells as headers, or the cells after it would be read out
    // with the header of the one before
    expect(within(first).getAllByRole('cell')).toHaveLength(2)
    const [nothing] = within(first).getAllByRole('cell')
    expect(nothing).toBeEmptyDOMElement()
    expect(nothing).toHaveClass('max-sm:sr-only', 'sm:table-cell')

    const [why] = within(second).getAllByRole('cell')
    expect(why).toHaveTextContent('Late')
    expect(why).not.toHaveClass('max-sm:sr-only')
  })

  it('puts short values on one line under the name, with a dot between two', () => {
    renderTable({
      columns: [
        columns[1],
        {
          id: 'kind',
          header: 'Kind',
          cell: (row) => (row.id === 't2' ? null : row.kind),
          onSmall: 'line',
        },
        {
          id: 'when',
          header: 'When',
          cell: (row) => (row.id === 't3' ? null : 'Dec 20'),
          onSmall: 'line',
        },
      ],
    })
    const dotsOf = (row: HTMLElement) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => within(cell).queryByText('·') !== null)
    const [, first, second, third] = screen.getAllByRole('row')
    // Behind the first: a line that wraps never begins with a dot
    expect(dotsOf(first)).toEqual([true, false])
    expect(within(first).getAllByRole('cell')[0]).toHaveTextContent(/·$/)
    // Only the date is there, and only the kind: nothing to set apart
    expect(dotsOf(second)).toEqual([false, false])
    expect(dotsOf(third)).toEqual([false, false])
    // They say by themselves what they are
    expect(within(first).queryByText('When')).toBeNull()
    for (const dot of screen.getAllByText('·')) {
      expect(dot).toHaveAttribute('aria-hidden', 'true')
      expect(dot).toHaveClass('sm:hidden')
    }
  })

  it('puts one value across from the name, and keeps room for it', () => {
    renderTable({
      columns: [columns[0], { ...columns[2], onSmall: 'aside' }],
    })
    const [state] = screen.getAllByRole('cell')
    expect(state).toHaveClass('absolute', 'right-4', 'sm:static')
    expect(within(state).queryByText('State')).toBeNull()
    expect(screen.getAllByRole('rowheader')[0]).toHaveClass('pr-28')
  })
})

describe('DataTable: rows of one height', () => {
  const long = 'The provider stayed down for longer than the last attempt'
  const reason = (
    patch: Partial<DataTableColumn<Transfer>>
  ): DataTableColumn<Transfer>[] => [
    columns[0],
    {
      id: 'why',
      header: 'Why',
      cell: () => long,
      ...patch,
    } as (typeof columns)[0],
  ]
  const value = () => screen.getAllByText(long)[0]

  it('keeps every value on one line in the table, and wraps it on a phone', () => {
    renderTable({ columns: reason({}) })
    expect(value()).toHaveClass('sm:whitespace-nowrap')
    expect(value()).not.toHaveClass('whitespace-nowrap')
    expect(value().closest('td')).toHaveClass('sm:h-11', 'sm:align-middle')
  })

  it('cuts a long value in the column that takes the room left, with all of it in the title', () => {
    renderTable({ columns: reason({ grow: true }) })
    expect(value()).toHaveClass('sm:truncate')
    expect(value()).toHaveAttribute('title', long)
  })

  it('lets a sentence wrap that has to be read whole, and then every row starts at its top', () => {
    renderTable({ columns: reason({ nowrap: false }) })
    expect(value()).not.toHaveClass('sm:whitespace-nowrap')
    expect(screen.getAllByRole('rowheader')[0]).toHaveClass('sm:align-top')
  })
})

describe('DataTable: columns for one width', () => {
  it.each([
    ['wideOnly', ['sm:hidden', 'xl:table-cell']],
    ['smallOnly', ['sm:hidden']],
    ['hideOnSmall', ['hidden', 'sm:table-cell']],
  ] as const)(
    'shows the header of a %s column where its cells show',
    (only, classes) => {
      renderTable({
        columns: [
          columns[0],
          { ...columns[3], hideOnSmall: false, [only]: true },
        ],
      })
      expect(screen.getAllByRole('columnheader')[1]).toHaveClass(...classes)
      for (const cell of screen.getAllByRole('cell')) {
        expect(cell).toHaveClass(...classes)
      }
    }
  )
})

describe('DataTable: a column of amounts', () => {
  const amounts: Record<string, DataTableAmount | null> = {
    t1: { value: '-1234.5', symbol: '$' },
    t2: { value: '0.12345678', currency: 'ACUSD' },
    t3: null,
  }
  const show = (unit?: string, from = amounts) =>
    renderTable({
      columns: [
        columns[0],
        {
          id: 'amount',
          header: 'Amount',
          amount: (row) => from[row.id],
          unit,
        },
      ],
    })
  /** What the style sheet writes to keep room. It is no text of the page. */
  const roomIn = (cell: HTMLElement) => ({
    digits: cell.querySelector('[data-digits]')?.getAttribute('data-digits'),
    code: cell.querySelector('[data-widest]')?.getAttribute('data-widest'),
  })

  it('writes them as amounts, to the right, and nothing for none', () => {
    show()
    const [dollars, tokens, none] = screen.getAllByRole('cell')
    expect(dollars.textContent).toBe('Amount\u2212$1,234.50')
    expect(tokens.textContent).toBe('Amount0.12345678 ACUSD')
    expect(dollars).toHaveClass('tabular-nums', 'sm:text-right')
    expect(none).toBeEmptyDOMElement()
  })

  it('puts their decimal marks under each other, whatever they have behind them', () => {
    show()
    const [dollars, tokens] = screen.getAllByRole('cell')
    // Two decimals next to eight, and no code next to the longest one
    expect(roomIn(dollars)).toEqual({ digits: '000000', code: ' ACUSD' })
    expect(roomIn(tokens)).toEqual({ digits: undefined, code: ' ACUSD' })
    // The heading ends where the numbers do
    expect(roomIn(screen.getAllByRole('columnheader')[1]).code).toBe(' ACUSD')
  })

  it('keeps the room of a code the column can have, also while no row has one', () => {
    const dollars = { value: '5.00', symbol: '$' }
    show('ACUSD', { t1: dollars, t2: dollars, t3: dollars })
    expect(roomIn(screen.getAllByRole('cell')[0]).code).toBe(' ACUSD')
  })

  it('keeps no room where nobody needs it', () => {
    const dollars = { value: '5.00', symbol: '$' }
    show(undefined, { t1: dollars, t2: dollars, t3: null })
    expect(roomIn(screen.getAllByRole('cell')[0])).toEqual({
      digits: undefined,
      code: undefined,
    })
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
