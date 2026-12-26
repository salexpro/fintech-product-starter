import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { DEMO_NIGHT_BEGINS, DEMO_NIGHT_BEGINS_UTC, nightOf } from './night'

describe('a night of the demo', () => {
  it.each([
    ['the first call', '2026-12-25T04:12:00.000Z', '2026-12-25T03:00:00.000Z'],
    ['a late second', '2026-12-25T12:31:00.000Z', '2026-12-25T03:00:00.000Z'],
    [
      'its first moment',
      '2026-12-25T03:00:00.000Z',
      '2026-12-25T03:00:00.000Z',
    ],
    ['the one before', '2026-12-25T02:59:59.999Z', '2026-12-24T03:00:00.000Z'],
    ['a new year', '2027-01-01T00:30:00.000Z', '2026-12-31T03:00:00.000Z'],
  ])('began at 03:00 UTC, for %s', (_, now, began) => {
    expect(nightOf(new Date(now)).toISOString()).toBe(began)
  })

  it('leaves the time it is given alone', () => {
    const now = new Date('2026-12-25T12:31:00.000Z')
    nightOf(now)
    expect(now.toISOString()).toBe('2026-12-25T12:31:00.000Z')
  })

  it('is written the same way in a sentence', () => {
    expect(DEMO_NIGHT_BEGINS).toBe(
      `${String(DEMO_NIGHT_BEGINS_UTC).padStart(2, '0')}:00 UTC`
    )
  })

  // Moved apart, the platform's own call could fall into the night before
  // and be skipped, or the workflow's could come first
  it('begins an hour before the platform calls, and the workflow comes last', () => {
    const read = (path: string) =>
      readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
    const { crons } = JSON.parse(read('vercel.json')) as {
      crons: { path: string; schedule: string }[]
    }
    // Whoever makes a product of this takes the entry out (docs/demo.md)
    const platform = crons.find(({ path }) => path === '/api/cron/demo-reset')
    expect([undefined, `0 ${DEMO_NIGHT_BEGINS_UTC + 1} * * *`]).toContain(
      platform?.schedule
    )

    const workflow = read('.github/workflows/demo-reset.yml')
    const [, minute, hour] = /- cron: '(\d+) (\d+) \* \* \*'/.exec(workflow)!
    // The platform starts its jobs at any minute of the hour it names
    expect(Number(hour) * 60 + Number(minute)).toBeGreaterThanOrEqual(
      (DEMO_NIGHT_BEGINS_UTC + 2) * 60
    )
  })
})
