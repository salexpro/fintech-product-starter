import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { machineFor } from '~domain/transfers/states'
import type { TransferKind } from '~domain/transfers/transfer'

// The diagrams in docs/flows are drawn by hand. These tests hold each
// one to the machine it draws, so a move the code allows is never left
// out of the picture, and the picture shows no move the code refuses.

const DOCS: Record<TransferKind, string> = {
  deposit: '../../../docs/flows/deposit.md',
  withdrawal: '../../../docs/flows/withdrawal.md',
}

/** The `from --> to` arrows of the state diagram in a flow doc. */
function arrowsOf(kind: TransferKind): Set<string> {
  const doc = readFileSync(new URL(DOCS[kind], import.meta.url), 'utf8')
  const diagram = /```mermaid\nstateDiagram-v2\n([\s\S]*?)```/.exec(doc)
  if (!diagram) throw new Error(`No state diagram in the ${kind} doc`)
  const arrows = new Set<string>()
  for (const line of diagram[1].split('\n')) {
    const arrow = /^\s*(\w+)\s*-->\s*(\w+)/.exec(line)
    if (arrow && arrow[1] !== '[*]') arrows.add(`${arrow[1]} --> ${arrow[2]}`)
  }
  return arrows
}

describe.each(['deposit', 'withdrawal'] as const)('the %s diagram', (kind) => {
  const machine = machineFor(kind)
  const arrows = arrowsOf(kind)

  it('draws every move the machine allows, out of parked aside', () => {
    // Where a parked transfer may go has a table of its own in the doc
    for (const from of machine.states) {
      if (from === 'parked') continue
      for (const to of machine.next(from)) {
        expect(arrows, `${from} --> ${to}`).toContain(`${from} --> ${to}`)
      }
    }
  })

  it('draws no move the machine refuses', () => {
    for (const arrow of arrows) {
      const [from, to] = arrow.split(' --> ')
      expect(machine.canTransition(from as never, to as never), arrow).toBe(
        true
      )
    }
  })
})
