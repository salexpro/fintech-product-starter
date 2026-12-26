import { describe, expect, it } from 'vitest'

import { InvalidTransitionError } from '../shared/state-machine'
import {
  depositMachine,
  DEPOSIT_STATES,
  IN_FLIGHT_STATES,
  isClosedState,
  isInFlightState,
  isWatchedState,
  machineFor,
  PARKABLE_STATES,
  parkedExits,
  STATES_BY_KIND,
  TRANSFER_STATES,
  withdrawalMachine,
  WITHDRAWAL_STATES,
  type TransferState,
} from './states'
import { TRANSFER_KINDS } from './transfer'

describe('the deposit machine', () => {
  it('starts as created and ends as returned or failed', () => {
    expect(depositMachine.initial).toBe('created')
    expect([...depositMachine.terminal].sort()).toEqual(['failed', 'returned'])
  })

  it('walks the normal path, one step at a time', () => {
    const path: TransferState[] = ['created', 'submitted', 'pending', 'settled']
    for (const [index, from] of path.slice(0, -1).entries()) {
      expect(
        depositMachine.canTransition(from as never, path[index + 1] as never)
      ).toBe(true)
    }
  })

  it('lets the bank send a deposit back before and after it settles', () => {
    expect(depositMachine.canTransition('submitted', 'returned')).toBe(true)
    expect(depositMachine.canTransition('pending', 'returned')).toBe(true)
    expect(depositMachine.canTransition('settled', 'returned')).toBe(true)
  })

  it('parks a settled deposit whose late return the ledger refuses', () => {
    expect(depositMachine.canTransition('settled', 'parked')).toBe(true)
  })

  it('never jumps from created to settled, and never leaves an end', () => {
    expect(() => depositMachine.assertTransition('created', 'settled')).toThrow(
      InvalidTransitionError
    )
    for (const end of depositMachine.terminal) {
      expect(depositMachine.next(end)).toEqual([])
    }
  })
})

describe('the withdrawal machine', () => {
  it('starts as created and ends as rejected, failed or returned', () => {
    expect(withdrawalMachine.initial).toBe('created')
    expect([...withdrawalMachine.terminal].sort()).toEqual([
      'failed',
      'rejected',
      'returned',
    ])
  })

  it('goes to the payout when screening clears, and waits when it holds', () => {
    expect(withdrawalMachine.next('created')).toEqual(
      expect.arrayContaining(['held', 'submitting'])
    )
    expect([...withdrawalMachine.next('held')].sort()).toEqual([
      'exchanging',
      'failed',
      'rejected',
      'submitting',
    ])
  })

  it('can fail before the payout, when the address of a send was removed', () => {
    expect(withdrawalMachine.canTransition('created', 'failed')).toBe(true)
    expect(withdrawalMachine.canTransition('held', 'failed')).toBe(true)
  })

  it('leaves the wait for the Travel Rule only for the payout or an end, and is never parked there', () => {
    expect([...withdrawalMachine.next('exchanging')].sort()).toEqual([
      'failed',
      'rejected',
      'submitting',
    ])
    expect(withdrawalMachine.canTransition('exchanging', 'submitted')).toBe(
      false
    )
    expect(parkedExits('withdrawal', 'exchanging')).toEqual([])
  })

  it('never pays out a held withdrawal without a decision', () => {
    expect(withdrawalMachine.canTransition('held', 'submitted')).toBe(false)
    expect(withdrawalMachine.canTransition('held', 'settled')).toBe(false)
    expect(withdrawalMachine.canTransition('created', 'submitted')).toBe(false)
  })

  it('keeps a parked withdrawal away from rejection', () => {
    expect(withdrawalMachine.canTransition('parked', 'rejected')).toBe(false)
  })

  it('lets a person settle a parked withdrawal the bank really paid', () => {
    expect(withdrawalMachine.canTransition('parked', 'settled')).toBe(true)
  })
})

describe('leaving parked', () => {
  it('goes back only to the state it was parked from, never further on', () => {
    // Parked before screening: it never skips screening
    expect(parkedExits('withdrawal', 'created')).not.toContain('submitting')
    expect(parkedExits('withdrawal', 'created')).toContain('created')
    expect(parkedExits('withdrawal', 'submitting')).not.toContain('submitted')
    expect(parkedExits('deposit', 'submitted')).not.toContain('pending')
    expect(parkedExits('deposit', 'submitted')).not.toContain('created')
  })

  it('may end as settled only where the provider had the transfer', () => {
    expect(parkedExits('withdrawal', 'submitting')).toContain('settled')
    expect(parkedExits('withdrawal', 'submitted')).toContain('settled')
    expect(parkedExits('withdrawal', 'created')).not.toContain('settled')
    expect(parkedExits('deposit', 'pending')).toContain('settled')
    expect(parkedExits('deposit', 'created')).not.toContain('settled')
  })

  it('names exits for every state a transfer can be parked from, and only those', () => {
    for (const kind of TRANSFER_KINDS) {
      const machine = machineFor(kind)
      for (const state of machine.states) {
        const exits = parkedExits(kind, state)
        if (!machine.canTransition(state, 'parked')) {
          expect(exits, `${kind} ${state}`).toEqual([])
          continue
        }
        expect(exits, `${kind} ${state}`).toContain(state)
        for (const exit of exits) {
          expect(machine.canTransition('parked', exit), `${kind} ${exit}`).toBe(
            true
          )
          expect(
            exit === state || machine.isTerminal(exit) || exit === 'settled'
          ).toBe(true)
        }
      }
    }
    expect(PARKABLE_STATES.deposit).toEqual([
      'created',
      'submitted',
      'pending',
      'settled',
    ])
    expect(PARKABLE_STATES.withdrawal).toEqual([
      'created',
      'submitting',
      'submitted',
    ])
  })
})

describe('the states of both kinds', () => {
  it('lists every state once, for the CHECK on the column', () => {
    expect(new Set(TRANSFER_STATES).size).toBe(TRANSFER_STATES.length)
    expect([...TRANSFER_STATES].sort()).toEqual(
      [...new Set([...DEPOSIT_STATES, ...WITHDRAWAL_STATES])].sort()
    )
  })

  it('gives each kind its own machine', () => {
    for (const kind of TRANSFER_KINDS) {
      expect(machineFor(kind).states).toEqual(STATES_BY_KIND[kind])
    }
  })

  it('names only states of the kind as watched, in flight or closed', () => {
    for (const kind of TRANSFER_KINDS) {
      const own = new Set<string>(STATES_BY_KIND[kind])
      for (const state of TRANSFER_STATES) {
        if (own.has(state)) continue
        expect(isWatchedState(kind, state)).toBe(false)
        expect(isInFlightState(kind, state)).toBe(false)
      }
    }
    for (const state of IN_FLIGHT_STATES) {
      expect(TRANSFER_STATES).toContain(state)
    }
  })

  it('counts a held or parked transfer as waiting for a person, not in flight', () => {
    expect(isInFlightState('withdrawal', 'held')).toBe(false)
    expect(isInFlightState('withdrawal', 'parked')).toBe(false)
    expect(isInFlightState('deposit', 'parked')).toBe(false)
    expect(isInFlightState('deposit', 'submitted')).toBe(true)
    expect(isInFlightState('withdrawal', 'submitting')).toBe(true)
    expect(isInFlightState('withdrawal', 'exchanging')).toBe(true)
  })

  it('keeps watching a settled bank transfer, which can still come back', () => {
    expect(isWatchedState('deposit', 'settled')).toBe(true)
    expect(isWatchedState('withdrawal', 'settled')).toBe(true)
    expect(isWatchedState('deposit', 'created')).toBe(false)
  })

  it('calls closed only the ends where the money did not move', () => {
    const closed = TRANSFER_STATES.filter(isClosedState).sort()
    expect(closed).toEqual(['failed', 'rejected', 'returned'])
    // A parked transfer may still go through, so a replay of its
    // request still answers with the stored success
    expect(isClosedState('parked')).toBe(false)
    expect(isClosedState('settled')).toBe(false)
  })

  it('makes every closed state an end of the machine that has it', () => {
    for (const kind of TRANSFER_KINDS) {
      const machine = machineFor(kind)
      for (const state of machine.states) {
        if (isClosedState(state)) expect(machine.isTerminal(state)).toBe(true)
      }
    }
  })
})
