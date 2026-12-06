import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { AuditTrail, type AuditTrailData } from './AuditTrail'

type Entry = AuditTrailData['entries'][number]

const entry = (overrides: Partial<Entry> = {}): Entry => ({
  id: '12',
  at: '2026-03-02T09:00:00.000Z',
  actor: { type: 'operator', id: 'user_morgan', name: 'Morgan Diaz' },
  action: 'transfers.transfer.unparked',
  severity: 'high',
  trigger: 'api',
  requestId: 'req_1',
  changes: [
    { field: 'state', label: 'State', before: 'parked', after: 'failed' },
    { field: 'note', label: 'Note', before: null, after: 'DUPLICATE' },
  ],
  ...overrides,
})

const region = () => screen.getByRole('region', { name: 'Audit trail' })

describe('AuditTrail', () => {
  it('shows who did what, when, how serious, and what changed', () => {
    render(<AuditTrail trail={{ entries: [entry()], truncated: false }} />)
    const trail = region()
    expect(
      within(trail).getByRole('link', { name: 'Transfer unparked' })
    ).toHaveAttribute('href', '/ops/audit/12')
    expect(within(trail).getByText(/by Morgan Diaz/)).toBeVisible()
    // One plain line: the thing is named once
    expect(
      within(trail).getByRole('link', { name: 'Transfer unparked' })
        .parentElement
    ).toHaveTextContent(/^Transfer unparked by Morgan Diaz$/)
    expect(within(trail).getByText('High')).toBeVisible()
    expect(within(trail).getByText('parked to failed')).toBeVisible()
    // A first value is shown alone
    expect(within(trail).getByText('DUPLICATE')).toBeVisible()
  })

  it('shows a field that did not change once, never "x to x"', () => {
    render(
      <AuditTrail
        trail={{
          entries: [
            entry({
              changes: [
                {
                  field: 'state',
                  label: 'State',
                  before: 'open',
                  after: 'open',
                },
              ],
            }),
          ],
          truncated: false,
        }}
      />
    )
    expect(within(region()).getByText('open')).toBeVisible()
    expect(within(region()).queryByText('open to open')).toBeNull()
  })

  it('names the system and keeps the id of a person it cannot name', () => {
    render(
      <AuditTrail
        trail={{
          entries: [
            entry({
              id: '1',
              actor: { type: 'system', id: null, name: null },
            }),
            entry({
              id: '2',
              actor: { type: 'operator', id: 'user_gone', name: null },
            }),
          ],
          truncated: false,
        }}
      />
    )
    expect(within(region()).getByText(/by the system/)).toBeVisible()
    expect(within(region()).getByText(/by user_gone/)).toBeVisible()
  })

  it('says when older rows are left out', () => {
    render(<AuditTrail trail={{ entries: [entry()], truncated: true }} />)
    expect(
      within(region()).getByText(
        'Only the latest rows are shown. The audit log has them all.'
      )
    ).toBeVisible()
  })

  it('says when there is nothing yet', () => {
    render(<AuditTrail trail={{ entries: [], truncated: false }} />)
    expect(
      within(region()).getByText(
        'Nothing about this record is in the audit log yet.'
      )
    ).toBeVisible()
  })

  it('says so to a role that does not read the audit log', () => {
    render(<AuditTrail trail={null} headingLevel="h3" />)
    expect(
      within(region()).getByText('Your role does not read the audit log.')
    ).toBeVisible()
    expect(
      screen.getByRole('heading', { level: 3, name: 'Audit trail' })
    ).toBeVisible()
  })
})
