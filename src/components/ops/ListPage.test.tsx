import { render, screen } from '@testing-library/react'
import { use, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { ListPage } from './ListPage'

// It runs on the server alone, and the pages test what it reads
vi.mock('./OpsData', () => ({
  OpsData: ({ children }: { children: ReactNode }) => children,
}))

describe('ListPage', () => {
  it('says what the list is and what it is for, and has its note below it', () => {
    render(
      <ListPage
        title="Orders"
        about="Each order and where it stands."
        seeds={[]}
        note={<p>Something for a visitor</p>}
      >
        <p>The rows</p>
      </ListPage>
    )
    expect(
      screen.getByRole('heading', { level: 1, name: 'Orders' })
    ).toBeVisible()
    expect(screen.getByText('Each order and where it stands.')).toBeVisible()
    const rows = screen.getByText('The rows')
    const note = screen.getByText('Something for a visitor')
    expect(rows.compareDocumentPosition(note)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
  })

  it('has its name on screen before the list is there', () => {
    const never = new Promise<string>(() => {})
    const Rows = () => use(never)
    render(
      <ListPage
        title="Orders"
        about="Each order and where it stands."
        seeds={[]}
      >
        <Rows />
      </ListPage>
    )
    expect(screen.getByRole('heading', { name: 'Orders' })).toBeVisible()
  })
})
