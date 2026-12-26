'use client'

/* The table carries its roles in the markup on purpose: below the small
   breakpoint its parts are displayed as blocks, and some browsers then
   stop exposing a table to screen readers unless the roles are there. */
/* eslint-disable jsx-a11y/no-redundant-roles, jsx-a11y/no-interactive-element-to-noninteractive-role */

import type { ComponentType, CSSProperties, MouseEvent, ReactNode } from 'react'

import { AmountDisplay } from '../AmountDisplay'
import { ContentState } from '../ContentState'
import { formatAmount } from '../lib/amount'
import { cn } from '../lib/cn'
import { Skeleton } from '../Skeleton'

/** An amount for a column of amounts, written as AmountDisplay writes one. */
export interface DataTableAmount {
  /** A plain decimal string from the API, such as "-173.50". */
  value: string
  /** Symbol written before the number, such as "$". */
  symbol?: string
  /** Asset code, written after the number when there is no symbol. */
  currency?: string
  /** Fewest decimals shown. Defaults to 2. */
  minDecimals?: number
  /** Most decimals shown. Defaults to all. */
  maxDecimals?: number
  sign?: 'negative' | 'always' | 'never'
}

interface ColumnBase {
  /** Unique within the table. */
  id: string
  /** The column heading. On a phone it labels the value in each card. */
  header: string
  /** Where the content sits from the small breakpoint up. */
  align?: 'start' | 'center' | 'end'
  /**
   * Counts and times: aligned to the end, with tabular figures, so the
   * digits of one row sit under the digits of the next.
   */
  numeric?: boolean
  /**
   * Every value stays on one line, so every row is as high as the next.
   * Set it to false for a sentence that has to be read whole: the rows of
   * the table are then as high as they need to be.
   */
  nowrap?: boolean
  /**
   * The room the column takes in the table, such as `8rem`, whatever is in
   * it. With it the columns stand still when other rows come, and the
   * placeholders stand where the rows will. A wider value still gets more.
   */
  width?: string
  /**
   * Takes the room the other columns leave. A value that is longer is cut
   * with an ellipsis, and text has the whole of it in its title. For one
   * column of a table, or two that share it.
   */
  grow?: boolean
  /** Only in a table that is wide, for a column that others can do without. */
  wideOnly?: boolean
  /**
   * Only in the card a row becomes on a phone, for a value that stands
   * inside another cell of the table.
   */
  smallOnly?: boolean
  /**
   * Left out of the card a row becomes on a phone, for a column that
   * only adds detail. Its header goes with it. The first column always
   * shows: it names the row and holds its link.
   */
  hideOnSmall?: boolean
  /**
   * Where the value goes in the card a row becomes on a phone:
   * - `row`, the default: on a line of its own, after its heading;
   * - `line`: without its heading, on the line under the name of the row,
   *   for a value that says by itself what it is, such as a name or a date;
   * - `aside`: across from the name of the row, for one short value, such
   *   as a state. One column of a table at most.
   */
  onSmall?: 'row' | 'line' | 'aside'
}

interface CellColumn<Row> extends ColumnBase {
  /** What the cell of one row shows. Null or an empty text for nothing. */
  cell: (row: Row) => ReactNode
  amount?: undefined
}

interface AmountColumn<Row> extends ColumnBase {
  /**
   * The amount of one row, or null for none. The amounts stand to the right
   * with their decimal marks under each other, also when some have more
   * decimals than others or an asset code behind them.
   */
  amount: (row: Row) => DataTableAmount | null
  /**
   * The longest asset code the column can have, such as "ACUSD". Its room
   * is then kept also while no row has one, so nothing moves with the rows.
   */
  unit?: string
  cell?: undefined
}

export type DataTableColumn<Row> = CellColumn<Row> | AmountColumn<Row>

/**
 * How a value breaks where it may. In a card on a phone anything may
 * break, so no row is ever wider than the screen. In a table a cell that
 * may break anywhere counts as one letter wide, and the browser then
 * squeezes a column of words as hard as a column of ids. So there it breaks
 * only a word that cannot fit, and keeps its width for its longest word.
 */
const BREAKS = '[overflow-wrap:anywhere] sm:[overflow-wrap:break-word]'

const isNumeric = <Row,>(column: DataTableColumn<Row>) =>
  Boolean(column.numeric || column.amount)

/** Nothing to show: an empty cell, and on a phone no line for it. */
const isNothing = (content: ReactNode) =>
  content === null ||
  content === undefined ||
  content === false ||
  content === ''

/** The props a link component gets, such as the router's own link. */
export interface DataTableLinkProps {
  href: string
  className?: string
  children?: ReactNode
  'data-row-link'?: ''
}

export interface DataTableProps<Row> {
  /** At least one. The first names the row and holds its link. */
  columns: readonly DataTableColumn<Row>[]
  /** The rows, in the order the server sent them. Nothing is sorted here. */
  rows: readonly Row[] | undefined
  /** A key that is stable for a row across pages and reloads, such as its id. */
  rowKey: (row: Row) => string
  /**
   * What the table holds, such as "Open holds, the oldest first". It
   * names the table for screen readers, and shows when `showCaption`.
   */
  caption: ReactNode
  showCaption?: boolean
  /**
   * Where a row leads, such as its detail page. The first cell then
   * holds a real link, and a click anywhere else on the row follows it.
   * Keyboard and screen reader users get that one link per row.
   */
  rowHref?: (row: Row) => string
  /** Renders the row link. Pass the router's link; a plain `a` otherwise. */
  linkAs?: ComponentType<DataTableLinkProps>
  /** True while the first page loads, with nothing to show yet. */
  loading?: boolean
  /** How many placeholder rows to show while loading. */
  loadingRows?: number
  /**
   * The list did not load and there is nothing to show. Pass null when
   * rows from an earlier load are still on screen: they stay.
   */
  error?: {
    title?: ReactNode
    description?: ReactNode
    onRetry: () => void
    retryLabel?: string
  } | null
  /** What to say when the list is empty. */
  empty: { title: ReactNode; description?: ReactNode; action?: ReactNode }
  minHeight?: CSSProperties['minHeight']
  /**
   * The id of the table element. It takes focus by script (tabIndex
   * -1), for a pager that moves focus to the new page.
   */
  id?: string
  className?: string
}

const ALIGN = {
  start: 'sm:text-left',
  center: 'sm:text-center',
  end: 'sm:text-right',
} as const

/** Elements that act on a click of their own. A row click leaves them be. */
const INTERACTIVE =
  'a, button, input, select, textarea, summary, label, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])'

function alignOf<Row>(column: DataTableColumn<Row>): string {
  return ALIGN[column.align ?? (isNumeric(column) ? 'end' : 'start')]
}

/** Which of the three widths of the page a column shows at. */
const shownAt = <Row,>(column: DataTableColumn<Row>) =>
  cn(
    column.hideOnSmall && 'hidden sm:table-cell',
    column.wideOnly && 'sm:hidden xl:table-cell',
    column.smallOnly && 'sm:hidden'
  )

/** The room the amounts of a column need, so that their marks line up. */
interface AmountRoom {
  /** The most decimals an amount has. */
  decimals: number
  /** The longest asset code, or nothing when none has one. */
  unit: string
}

const decimalsOf = (amount: DataTableAmount) => {
  const { minDecimals = 2, maxDecimals } = amount
  const digits = formatAmount(amount.value, {
    minDecimals,
    maxDecimals,
  })?.digits
  return digits?.split('.')[1]?.length ?? 0
}

/** The code behind a number. A symbol before it says the same. */
const unitOf = ({ symbol, currency }: DataTableAmount) =>
  symbol ? '' : (currency ?? '')

function amountRoomOf<Row>(
  column: AmountColumn<Row>,
  rows: readonly Row[]
): AmountRoom {
  const amounts = rows.flatMap((row) => column.amount(row) ?? [])
  const units = [column.unit ?? '', ...amounts.map(unitOf)]
  return {
    decimals: Math.max(0, ...amounts.map(decimalsOf)),
    unit: units.reduce((a, b) => (b.length > a.length ? b : a)),
  }
}

/**
 * The room behind the numbers for the longest code, with the code of this
 * one in it. What keeps the room is written by the style sheet, so it is
 * in no text that is read, searched or copied.
 */
function UnitSlot({ unit, widest }: { unit: string; widest: string }) {
  if (widest === '') return null
  return (
    <span
      data-widest={` ${widest}`}
      className="font-normal whitespace-pre text-fg-muted sm:inline-grid sm:text-left sm:before:invisible sm:before:h-0 sm:before:content-[attr(data-widest)]"
    >
      {unit && ` ${unit}`}
    </span>
  )
}

function AmountText({
  amount,
  room,
}: {
  amount: DataTableAmount
  room: AmountRoom
}) {
  const { value, symbol, minDecimals, maxDecimals, sign } = amount
  const missing = room.decimals - decimalsOf(amount)
  return (
    <span className="whitespace-nowrap">
      <AmountDisplay
        value={value}
        symbol={symbol}
        minDecimals={minDecimals}
        maxDecimals={maxDecimals}
        sign={sign}
      />
      {missing > 0 && (
        // As wide as the digits it does not have
        <span
          aria-hidden
          data-digits={'0'.repeat(missing)}
          className="hidden tabular-nums sm:inline sm:before:invisible sm:before:content-[attr(data-digits)]"
        />
      )}
      <UnitSlot unit={unitOf(amount)} widest={room.unit} />
    </span>
  )
}

function DefaultLink({ children, ...props }: DataTableLinkProps) {
  return <a {...props}>{children}</a>
}

/**
 * Follows the row's link when the row is clicked somewhere else than on
 * a control: on a value, a pill, the space between. A click that ends a
 * text selection does nothing, so a value can still be copied. The
 * modifier keys go along, so a click with Cmd or Ctrl opens a new tab
 * where the browser does that for a link.
 */
function followRowLink(event: MouseEvent<HTMLTableRowElement>) {
  if (event.defaultPrevented) return
  // A control inside the row acts on its own. One around the table, such
  // as a tab panel that takes focus, is no reason to stop.
  const control = (event.target as Element).closest(INTERACTIVE)
  if (control && event.currentTarget.contains(control)) return
  if (window.getSelection()?.toString()) return
  const link =
    event.currentTarget.querySelector<HTMLAnchorElement>('[data-row-link]')
  if (!link) return
  if (event.button === 1) {
    window.open(link.href, '_blank', 'noopener')
    return
  }
  link.dispatchEvent(
    new window.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    })
  )
}

interface HeaderProps<Row> {
  columns: readonly DataTableColumn<Row>[]
  roomOf: (column: AmountColumn<Row>) => AmountRoom
}

function HeaderCells<Row>({ columns, roomOf }: HeaderProps<Row>) {
  return columns.map((column) => (
    <th
      key={column.id}
      role="columnheader"
      scope="col"
      style={{ width: column.width }}
      className={cn(
        'h-10 px-3 text-left text-caption font-medium text-fg-muted first:pl-4 last:pr-4 xl:whitespace-nowrap',
        column.grow && 'min-w-32',
        // Out with its cells, or a screen reader would pair the cells
        // after it with the wrong header
        shownAt(column),
        alignOf(column)
      )}
    >
      {column.header}
      {column.amount && (
        // The heading ends where the numbers do, and not where the codes do.
        // It is set in the size of the rows, and makes the line no higher
        <span aria-hidden className="text-body-sm leading-none">
          <UnitSlot unit="" widest={roomOf(column).unit} />
        </span>
      )}
    </th>
  ))
}

/**
 * The table with bars where the values will be: the same headings and
 * columns, and rows as high as the real ones, so little moves when the
 * rows come. It is a picture of a table, hidden from screen readers.
 */
function PlaceholderRows<Row>({
  columns,
  roomOf,
  rows,
}: HeaderProps<Row> & { rows: number }) {
  return (
    <div aria-hidden className="overflow-hidden">
      <table className="block w-full border-collapse sm:table">
        <thead className="hidden sm:table-header-group">
          <tr className="border-b border-border">
            <HeaderCells columns={columns} roomOf={roomOf} />
          </tr>
        </thead>
        <tbody className="block sm:table-row-group">
          {Array.from({ length: rows }, (_, index) => (
            <tr
              key={index}
              className="flex flex-col gap-2 border-b border-border px-4 py-3.5 last:border-b-0 sm:table-row"
            >
              {columns.map((column, at) => (
                <td
                  key={column.id}
                  className={cn(
                    'sm:h-11 sm:px-3 sm:first:pl-4 sm:last:pr-4',
                    // On a phone: a name, and a line under it
                    at > 1 && 'hidden sm:table-cell',
                    shownAt(column)
                  )}
                >
                  <Skeleton
                    shape="text"
                    className={cn(
                      'h-3 w-3/5 sm:w-3/4',
                      at === 1 && 'w-2/5',
                      isNumeric(column) && 'sm:ml-auto'
                    )}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * A list of records as a table, in the order the server chose: queues
 * have a fixed order, so there is no sorting here.
 *
 * - Columns are typed definitions: a header and a cell, or an amount. The
 *   amounts of a column stand with their decimal marks under each other.
 * - A row is one line of 44 px. What does not fit is cut with an ellipsis
 *   in the column that takes the room that is left (`grow`).
 * - A cell with nothing in it is empty. On a phone its line is left out.
 * - A row can lead to a detail page. Its first cell holds a real link,
 *   and the rest of the row follows it for the mouse. Nothing interactive
 *   is inside another control.
 * - Loading, empty and error states come from ContentState, with a
 *   retry for the error. They keep a height. Rows take only what they need.
 * - Below the small breakpoint each row is a card. The page never scrolls
 *   sideways at 320 px.
 */
export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  caption,
  showCaption = false,
  rowHref,
  linkAs: LinkAs = DefaultLink,
  loading = false,
  loadingRows = 6,
  error = null,
  empty,
  minHeight = '12rem',
  id,
  className,
}: DataTableProps<Row>) {
  const list = rows ?? []
  const status = loading
    ? 'loading'
    : error
      ? 'error'
      : list.length === 0
        ? 'empty'
        : 'ready'
  const [first] = columns
  if (!first) return null

  const rooms = new Map(
    columns.flatMap((column) =>
      column.amount ? [[column.id, amountRoomOf(column, list)] as const] : []
    )
  )
  const roomOf = (column: AmountColumn<Row>) => rooms.get(column.id)!
  const contentOf = (column: DataTableColumn<Row>, row: Row): ReactNode => {
    if (!column.amount) return column.cell(row)
    const amount = column.amount(row)
    return amount && <AmountText amount={amount} room={roomOf(column)} />
  }
  // One sentence in the table, and its rows start at the top
  const oneLine = columns.every((column) => column.nowrap ?? true)
  const cell = cn(
    'sm:h-11 sm:px-3 sm:first:pl-4 sm:last:pr-4',
    oneLine ? 'sm:py-0 sm:align-middle' : 'sm:py-3 sm:align-top'
  )
  const hasAside = columns.some((column) => column.onSmall === 'aside')

  /** A value, on one line or not, and cut where its column asks for it. */
  const valueIn = (column: DataTableColumn<Row>, content: ReactNode) => (
    <span
      title={column.grow && typeof content === 'string' ? content : undefined}
      className={cn(
        BREAKS,
        (column.nowrap ?? true) && 'sm:whitespace-nowrap',
        // No width of its own, so that the column can be narrower than it
        column.grow &&
          (column.nowrap ?? true) &&
          // The padding is room for the ring of a link in it
          'sm:-m-1 sm:block sm:w-0 sm:min-w-full sm:truncate sm:p-1'
      )}
    >
      {content}
    </span>
  )

  return (
    <ContentState
      status={status}
      // Rows take what they need. A list of two is no hole of ten
      minHeight={status === 'ready' ? 0 : minHeight}
      loadingLabel="Loading"
      loading={
        <PlaceholderRows columns={columns} roomOf={roomOf} rows={loadingRows} />
      }
      error={
        error
          ? {
              title: error.title ?? 'This list did not load',
              description: error.description ?? 'Try again in a moment.',
              onRetry: error.onRetry,
              retryLabel: error.retryLabel,
            }
          : undefined
      }
      empty={empty}
      className={className}
    >
      {/* A table can be wider than a narrow card. It then scrolls inside
          the card, and nothing of it is cut off */}
      <div className="sm:overflow-x-auto">
        <table
          id={id}
          tabIndex={-1}
          role="table"
          className="block w-full border-collapse text-body-sm outline-none sm:table"
        >
          <caption
            className={cn(
              showCaption
                ? 'block px-4 pt-4 pb-2 text-left text-label text-fg sm:table-caption'
                : 'sr-only'
            )}
          >
            {caption}
          </caption>
          {/* Out of sight on a phone, where each card labels its values,
            and still there for a screen reader */}
          <thead role="rowgroup" className="sr-only sm:not-sr-only">
            <tr role="row" className="border-b border-border">
              <HeaderCells columns={columns} roomOf={roomOf} />
            </tr>
          </thead>
          <tbody role="rowgroup" className="block sm:table-row-group">
            {list.map((row) => (
              <TableRow
                key={rowKey(row)}
                row={row}
                columns={columns}
                href={rowHref?.(row)}
                linkAs={LinkAs}
                cell={cell}
                hasAside={hasAside}
                contentOf={contentOf}
                valueIn={valueIn}
              />
            ))}
          </tbody>
        </table>
      </div>
    </ContentState>
  )
}

function TableRow<Row>({
  row,
  columns,
  href,
  linkAs: LinkAs,
  cell,
  hasAside,
  contentOf,
  valueIn,
}: {
  row: Row
  columns: readonly DataTableColumn<Row>[]
  href: string | undefined
  linkAs: ComponentType<DataTableLinkProps>
  /** The classes every cell has in the table. */
  cell: string
  hasAside: boolean
  contentOf: (column: DataTableColumn<Row>, row: Row) => ReactNode
  valueIn: (column: DataTableColumn<Row>, content: ReactNode) => ReactNode
}) {
  const [first, ...rest] = columns
  const name = valueIn(first, contentOf(first, row))
  const cells = rest.map((column) => ({
    column,
    content: contentOf(column, row),
  }))
  // On a phone the values of the line under the name are set apart by dots,
  // each behind its value: a line that wraps never begins with one
  const lastOnLine = cells.findLast(
    ({ column, content }) =>
      column.onSmall === 'line' && !column.hideOnSmall && !isNothing(content)
  )

  return (
    // The click is a pointer convenience only: the first cell holds the
    // link that keyboard and screen reader users follow
    <tr
      role="row"
      onClick={href ? followRowLink : undefined}
      onAuxClick={
        href
          ? (event) => {
              // The middle button. The right one opens a menu.
              if (event.button === 1) followRowLink(event)
            }
          : undefined
      }
      className={cn(
        'relative flex flex-wrap items-baseline gap-x-1.5 gap-y-1 border-b border-border px-4 py-3 last:border-b-0 sm:table-row sm:p-0',
        href &&
          'cursor-pointer transition-colors duration-(--duration-fast) ease-standard hover:bg-surface-hover'
      )}
    >
      <th
        role="rowheader"
        scope="row"
        className={cn(
          'basis-full text-left font-normal sm:table-cell',
          // Room for what stands across from it
          hasAside && 'pr-28',
          cell,
          alignOf(first),
          isNumeric(first) && 'tabular-nums'
        )}
      >
        {href ? (
          <LinkAs
            href={href}
            data-row-link=""
            className="rounded-control font-medium text-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {name}
          </LinkAs>
        ) : (
          <span className="font-medium text-fg">{name}</span>
        )}
      </th>
      {cells.map(({ column, content }) => {
        const place = column.onSmall ?? 'row'
        const nothing = isNothing(content)
        return (
          <td
            key={column.id}
            role="cell"
            className={cn(
              'sm:table-cell',
              // On a phone: the line under the name first, then the rest
              place === 'row' &&
                'order-2 flex basis-full items-baseline justify-between gap-4',
              place === 'line' && 'order-1 text-fg-muted sm:text-fg',
              place === 'aside' && 'absolute top-3 right-4 sm:static',
              cell,
              // Out of sight on a phone, and still there for a screen
              // reader: it finds the header of a cell by counting
              nothing && 'max-sm:sr-only',
              shownAt(column),
              alignOf(column),
              isNumeric(column) && 'tabular-nums'
            )}
          >
            {/* The label of the value on a phone. A screen reader has the
                column header instead. */}
            {place === 'row' && !nothing && (
              <span aria-hidden className="shrink-0 text-fg-muted sm:hidden">
                {column.header}
              </span>
            )}
            {!nothing && valueIn(column, content)}
            {place === 'line' && !nothing && column !== lastOnLine?.column && (
              <span aria-hidden className="ml-1.5 sm:hidden">
                ·
              </span>
            )}
          </td>
        )
      })}
    </tr>
  )
}
