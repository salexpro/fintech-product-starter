import { render, screen } from '@testing-library/react'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { inRepo } from './Inventory'
import { NOBODY_NOTICES, NobodyNotices } from './NobodyNotices'

describe('the card about payments that stop', () => {
  const { answer, path, problem } = NOBODY_NOTICES

  it('says it for someone who does not read code, and is short', () => {
    expect(`${problem} ${answer}`).not.toMatch(
      /ledger|outbox|queue|cron|webhook|sweeper|heartbeat|\bjob\b|monitor/i
    )
    expect(problem.length).toBeLessThanOrEqual(35)
    expect(answer.length).toBeLessThanOrEqual(120)
  })

  it('shows the message as a team gets it, and where to read on', () => {
    render(
      <dl>
        <NobodyNotices />
      </dl>
    )
    expect(screen.getByRole('figure')).toHaveTextContent(
      /Now: Deposits from banks have stopped\.\s*Nothing has come through since 4 Mar, 09:12 UTC\./
    )
    expect(
      screen.getByRole('link', { name: `How it works: ${problem}` })
    ).toHaveAttribute('href', inRepo(path))
    expect(existsSync(join(process.cwd(), path))).toBe(true)
  })
})
