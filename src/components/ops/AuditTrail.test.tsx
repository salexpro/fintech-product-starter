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
    {
      field: 'note',
      label: 'Note',
      before: null,
      after: 'CONFIRMED_WITH_PROVIDER',
    },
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
    expect(within(trail).getByText('Parked to failed')).toBeVisible()
    // A first value is shown alone, in words, with its code beside them
    expect(within(trail).getByText('Note').parentElement).toHaveTextContent(
      /^NoteConfirmed with the provider CONFIRMED_WITH_PROVIDER$/
    )
  })

  it('leaves out what has nothing to say: an everyday severity, an empty field, the asset of an amount', () => {
    render(
      <AuditTrail
        trail={{
          entries: [
            entry({
              severity: 'info',
              changes: [
                { field: 'reason', label: 'Reason', before: null, after: null },
                { field: 'asset', label: 'Asset', before: null, after: 'USD' },
                {
                  field: 'amount',
                  label: 'Amount',
                  before: null,
                  after: '1250.00',
                },
              ],
            }),
          ],
          truncated: false,
        }}
      />
    )
    const trail = within(region())
    expect(trail.queryByText('Info')).toBeNull()
    expect(trail.queryByText('Reason')).toBeNull()
    expect(trail.queryByText('Asset')).toBeNull()
    expect(trail.getByText('$1,250.00')).toBeVisible()
  })

  it('names somebody a row holds by id, when the trail has their name', () => {
    const asked = (after: string) => ({
      field: 'requestedBy' as const,
      label: 'Asked for by',
      before: null,
      after,
    })
    render(
      <AuditTrail
        trail={{
          entries: [
            entry({ changes: [asked('user_morgan')] }),
            entry({ id: '13', changes: [asked('user_gone')] }),
          ],
          truncated: false,
        }}
      />
    )
    const [known, unknown] = within(region()).getAllByText('Asked for by')
    expect(known.nextElementSibling).toHaveTextContent('Morgan Diaz')
    // An id nobody here goes by stays an id
    expect(unknown.nextElementSibling).toHaveTextContent('user_gone')
  })

  it('names who asked for it, also when they did nothing to the record themselves', () => {
    render(
      <AuditTrail
        trail={{
          entries: [
            entry({
              changes: [
                {
                  field: 'requestedBy',
                  label: 'Asked for by',
                  before: null,
                  after: 'user_avery',
                },
              ],
              people: [{ id: 'user_avery', name: 'Avery Kim' }],
            }),
          ],
          truncated: false,
        }}
      />
    )
    expect(
      within(region()).getByText('Asked for by').nextElementSibling
    ).toHaveTextContent(/^Avery Kim$/)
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
    expect(within(region()).getByText('Open')).toBeVisible()
    expect(within(region()).queryByText(/open to open/i)).toBeNull()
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
    render(<AuditTrail trail={null} />)
    expect(
      within(region()).getByText('Your role does not read the audit log.')
    ).toBeVisible()
    expect(
      screen.getByRole('heading', { level: 2, name: 'Audit trail' })
    ).toBeVisible()
  })
})
