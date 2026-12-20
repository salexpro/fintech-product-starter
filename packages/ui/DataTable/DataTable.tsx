'use client'

/* The table carries its roles in the markup on purpose: below the small
   breakpoint its parts are displayed as blocks, and some browsers then
   stop exposing a table to screen readers unless the roles are there. */
/* eslint-disable jsx-a11y/no-redundant-roles, jsx-a11y/no-interactive-element-to-noninteractive-role */

import type { ComponentType, CSSProperties, MouseEvent, ReactNode } from 'react'

import { ContentState } from '../ContentState'
import { cn } from '../lib/cn'
import { Skeleton } from '../Skeleton'

export interface DataTableColumn<Row> {
  /** Unique within the table. */
  id: string
  /** The column heading. On a phone it labels the value in each card. */
  header: string
  /** What the cell of one row shows. */
  cell: (row: Row) => ReactNode
  /** Where the content sits from the small breakpoint up. */
  align?: 'start' | 'center' | 'end'
  /**
   * Amounts, counts and times: aligned to the end, with tabular
   * figures, so the digits of one row sit under the digits of the next.
   */
  numeric?: boolean
  /**
   * Left out of the card a row becomes on a phone, for a column that
   * only adds detail. Its header goes with it. The first column always
   * shows: it names the row and holds its link.
   */
  hideOnSmall?: boolean
  /**
   * Keeps the value on one line in a wide table: for a short one, such
   * as a time or a name, that reads better whole. A narrow table and a
   * card on a phone may still wrap it at its spaces. A numeric column
   * does so unless it says otherwise.
   */
  nowrap?: boolean
}

/** Whether a column's value stays on one line in the table. */
const staysOnOneLine = <Row,>(column: DataTableColumn<Row>) =>
  column.nowrap ?? column.numeric ?? false

/**
 * How a value breaks. In a card on a phone anything may break, so no
 * row is ever wider than the screen. In the table a cell that may
 * break anywhere counts as one letter wide, and the browser then
 * squeezes a column of words as hard as a column of ids: a word is cut
 * while an id beside it has room. So from the small breakpoint up a
 * cell breaks only a word that cannot fit, and keeps its width for its
 * longest word. Ids give way first, since their own markup lets them.
 */
const BREAKS = '[overflow-wrap:anywhere] sm:[overflow-wrap:break-word]'

/**
 * One line, from the width where a table of six columns has room for
 * it. Narrower than that the value wraps at its spaces, and the table
 * still fits its card.
 */
const ONE_LINE = 'xl:whitespace-nowrap'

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
  return ALIGN[column.align ?? (column.numeric ? 'end' : 'start')]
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

/**
 * A list of records as a table, in the order the server chose: queues
 * have a fixed order, so there is no sorting here.
 *
 * - Columns are typed definitions: a header, a cell, where it sits, and
 *   whether it holds figures.
 * - A row can lead to a detail page. Its first cell holds a real link,
 *   and the rest of the row follows it for the mouse. There is one link
 *   per row and nothing interactive inside another control.
 * - Loading, empty and error states come from ContentState, with a
 *   retry for the error.
 * - Below the small breakpoint each row is a card of labels and values,
 *   one under the other. The page never scrolls sideways at 320 px.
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
  loadingRows = 4,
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
  const [first, ...rest] = columns
  if (!first) return null

  return (
    <ContentState
      status={status}
      minHeight={minHeight}
      loadingLabel="Loading"
      loading={
        <div className="flex flex-col gap-3 p-4">
          {Array.from({ length: loadingRows }, (_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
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
      {/* A table of whole words can be wider than a narrow card. It
          then scrolls inside the card, and nothing of it is cut off */}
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
              {columns.map((column) => (
                <th
                  key={column.id}
                  role="columnheader"
                  scope="col"
                  className={cn(
                    // Two words may sit on two lines until the table is wide
                    'px-4 py-2.5 text-left text-caption font-medium text-fg-muted xl:whitespace-nowrap',
                    // Out with its cells, or a screen reader would pair
                    // the cells after it with the wrong header
                    column.hideOnSmall && 'hidden sm:table-cell',
                    alignOf(column)
                  )}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup" className="block sm:table-row-group">
            {list.map((row) => {
              const href = rowHref?.(row)
              return (
                // The click is a pointer convenience only: the first cell
                // holds the link that keyboard and screen reader users follow
                <tr
                  key={rowKey(row)}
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
                    'block border-b border-border px-4 py-3 last:border-b-0 sm:table-row sm:p-0',
                    href &&
                      'cursor-pointer transition-colors duration-(--duration-fast) ease-standard hover:bg-surface-hover'
                  )}
                >
                  <th
                    role="rowheader"
                    scope="row"
                    className={cn(
                      'block pb-1 text-left font-normal sm:table-cell sm:px-4 sm:py-3 sm:pb-3 sm:align-top',
                      alignOf(first),
                      first.numeric && 'tabular-nums'
                    )}
                  >
                    {href ? (
                      <LinkAs
                        href={href}
                        data-row-link=""
                        className={cn(
                          'rounded-control font-medium text-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring',
                          BREAKS,
                          staysOnOneLine(first) && ONE_LINE
                        )}
                      >
                        {first.cell(row)}
                      </LinkAs>
                    ) : (
                      <span
                        className={cn(
                          'font-medium text-fg',
                          BREAKS,
                          staysOnOneLine(first) && ONE_LINE
                        )}
                      >
                        {first.cell(row)}
                      </span>
                    )}
                  </th>
                  {rest.map((column) => (
                    <td
                      key={column.id}
                      role="cell"
                      className={cn(
                        'flex items-baseline justify-between gap-4 py-0.5 sm:table-cell sm:px-4 sm:py-3 sm:align-top',
                        column.hideOnSmall && 'hidden',
                        alignOf(column),
                        column.numeric && 'tabular-nums'
                      )}
                    >
                      {/* The label of the value on a phone. A screen
                        reader has the column header instead. */}
                      <span
                        aria-hidden
                        className="shrink-0 text-fg-muted sm:hidden"
                      >
                        {column.header}
                      </span>
                      <span
                        className={cn(
                          'min-w-0 text-right',
                          BREAKS,
                          staysOnOneLine(column) && ONE_LINE
                        )}
                      >
                        {column.cell(row)}
                      </span>
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </ContentState>
  )
}
