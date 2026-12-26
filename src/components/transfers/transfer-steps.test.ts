import { describe, expect, it } from 'vitest'

import type { ApiTimelineEntry } from './transfer-queries'
import { transferSteps } from './transfer-steps'

const asked: ApiTimelineEntry = {
  id: '1',
  state: 'created',
  at: '2026-03-01T10:00:00.000Z',
  title: 'Deposit requested',
  description: 'We ask your bank for the money.',
  tone: 'done',
}

type Facts = Parameters<typeof transferSteps>[0]

const lastStep = (transfer: Facts) => transferSteps(transfer, [asked]).at(-1)!

describe('the steps of a transfer', () => {
  it('show the one still to come in grey while it is on its way', () => {
    const steps = transferSteps(
      { kind: 'deposit', rail: 'bank', state: 'processing' },
      [asked]
    )
    expect(steps.map(({ title, tone }) => [title, tone])).toEqual([
      ['Deposit requested', 'done'],
      ['Money arrives', 'upcoming'],
    ])
    // It has no time: nobody knows it yet
    expect(steps[1].at).toBeUndefined()
  })

  it('name the end of each way money goes out', () => {
    const out = { kind: 'withdrawal', state: 'processing' } as const
    expect(lastStep({ ...out, rail: 'bank' }).title).toBe('Money sent')
    expect(lastStep({ ...out, rail: 'chain' }).title).toBe('Confirmed')
  })

  it.each(['in_review', 'completed', 'returned', 'failed'] as const)(
    'promise nothing for one that is %s',
    (state) => {
      const transfer = { kind: 'withdrawal', rail: 'bank', state } as const
      expect(lastStep(transfer).title).toBe('Deposit requested')
    }
  )
})
