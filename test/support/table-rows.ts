import { within } from '@testing-library/react'

/**
 * A table as it reads: the headings, and then the values of each row. It
 * leaves out what is hidden from a screen reader, such as the label a value
 * has on a phone, and the buttons in a cell, such as the one that copies an
 * id. A cell with nothing in it is an empty text.
 */
export const rowsOf = (table: HTMLElement): string[][] =>
  within(table)
    .getAllByRole('row')
    .map((row) =>
      Array.from(row.children, (cell) => {
        const copy = cell.cloneNode(true) as HTMLElement
        for (const extra of copy.querySelectorAll(
          '[aria-hidden="true"], button'
        )) {
          extra.remove()
        }
        return copy.textContent ?? ''
      })
    )
