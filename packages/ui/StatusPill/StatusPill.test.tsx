import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { STATUS_PILL_STATUSES, StatusPill } from './StatusPill'

const labels = {
  pending: 'Pending',
  processing: 'Processing',
  settled: 'Settled',
  failed: 'Failed',
  held: 'On hold',
  review: 'In review',
  cancelled: 'Cancelled',
} as const

describe('StatusPill', () => {
  it.each(STATUS_PILL_STATUSES)('names the %s status in words', (status) => {
    render(<StatusPill status={status} />)
    const pill = screen.getByText(labels[status])
    expect(pill).toHaveAttribute('data-status', status)
  })

  it('takes a custom label', () => {
    render(<StatusPill status="failed" label="Returned" />)
    expect(screen.getByText('Returned')).toBeInTheDocument()
    expect(screen.queryByText('Failed')).not.toBeInTheDocument()
  })

  it('shows what waits for a person in amber, and never in green', () => {
    render(
      <>
        <StatusPill status="review" />
        <StatusPill status="held" />
      </>
    )
    for (const label of ['In review', 'On hold']) {
      expect(screen.getByText(label).className).toContain('text-warning-100')
    }
  })

  it('uses a different tone for settled and failed', () => {
    render(
      <>
        <StatusPill status="settled" />
        <StatusPill status="failed" />
      </>
    )
    expect(screen.getByText('Settled').className).toContain('text-success-100')
    expect(screen.getByText('Failed').className).toContain('text-danger-100')
  })

  it('says in plain words, in a list, that something is where it should be', () => {
    const { rerender } = render(<StatusPill quiet status="settled" />)
    expect(screen.getByText('Settled').className).not.toMatch(/bg-/)
    // What needs a look keeps its colour
    rerender(<StatusPill quiet status="failed" />)
    expect(screen.getByText('Failed')).toHaveClass('bg-danger-10')
  })
})
