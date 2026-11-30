import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  defineStateMachine,
  InvalidTransitionError,
  StateMachineDefinitionError,
  type StateMachineDefinition,
} from './state-machine'

const transfer = defineStateMachine({
  name: 'transfer',
  states: ['pending', 'screening', 'submitted', 'settled', 'failed'],
  initial: 'pending',
  transitions: {
    pending: ['screening', 'failed'],
    screening: ['submitted', 'failed'],
    submitted: ['submitted', 'settled', 'failed'],
  },
  terminal: ['settled', 'failed'],
})

describe('defineStateMachine', () => {
  it('keeps what it was given', () => {
    expect(transfer.name).toBe('transfer')
    expect(transfer.initial).toBe('pending')
    expect(transfer.states).toEqual([
      'pending',
      'screening',
      'submitted',
      'settled',
      'failed',
    ])
    expect(transfer.terminal).toEqual(['settled', 'failed'])
  })

  it('allows the moves that are listed and no others', () => {
    expect(transfer.canTransition('pending', 'screening')).toBe(true)
    expect(transfer.canTransition('screening', 'submitted')).toBe(true)
    expect(transfer.canTransition('pending', 'settled')).toBe(false)
    expect(transfer.canTransition('screening', 'pending')).toBe(false)
    expect(transfer.canTransition('settled', 'failed')).toBe(false)
  })

  it('lets a state stay where it is only when it lists itself', () => {
    expect(transfer.canTransition('submitted', 'submitted')).toBe(true)
    expect(transfer.canTransition('pending', 'pending')).toBe(false)
  })

  it('says where a state can go next', () => {
    expect(transfer.next('pending')).toEqual(['screening', 'failed'])
    expect(transfer.next('settled')).toEqual([])
  })

  it('knows its terminal states', () => {
    expect(transfer.isTerminal('settled')).toBe(true)
    expect(transfer.isTerminal('failed')).toBe(true)
    expect(transfer.isTerminal('submitted')).toBe(false)
  })

  it('tells a state from any other value', () => {
    expect(transfer.isState('settled')).toBe(true)
    for (const value of ['SETTLED', 'refunded', '', 3, null, undefined, {}]) {
      expect(transfer.isState(value)).toBe(false)
    }
  })

  it('passes an allowed move through assertTransition', () => {
    expect(() => transfer.assertTransition('pending', 'failed')).not.toThrow()
  })

  it('throws a typed error that carries both states', () => {
    let thrown: unknown
    try {
      transfer.assertTransition('settled', 'pending')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(InvalidTransitionError)
    expect(thrown).toMatchObject({
      name: 'InvalidTransitionError',
      from: 'settled',
      to: 'pending',
      machine: 'transfer',
      message: 'transfer: cannot go from settled to pending',
    })
  })

  it('leaves the machine name out of the message when it has none', () => {
    const light = defineStateMachine({
      states: ['off', 'on'],
      initial: 'off',
      transitions: { off: ['on'], on: ['off'] },
      terminal: [],
    })
    expect(() => light.assertTransition('off', 'off')).toThrow(
      'cannot go from off to off'
    )
  })

  it('does not hand out lists a caller could change', () => {
    expect(Object.isFrozen(transfer.states)).toBe(true)
    expect(Object.isFrozen(transfer.terminal)).toBe(true)
    expect(Object.isFrozen(transfer.next('pending'))).toBe(true)
    expect(Object.isFrozen(transfer.next('settled'))).toBe(true)
  })

  it('is not changed by a later edit to its definition', () => {
    const states = ['open', 'closed']
    const targets = ['closed']
    const door = defineStateMachine({
      states,
      initial: 'open',
      transitions: { open: targets },
      terminal: ['closed'],
    })
    states.push('ajar')
    targets.push('open')
    expect(door.states).toEqual(['open', 'closed'])
    expect(door.next('open')).toEqual(['closed'])
  })
})

describe('a definition that contradicts itself', () => {
  const base = {
    states: ['a', 'b', 'c'],
    initial: 'a',
    transitions: { a: ['b'], b: ['c'] },
    terminal: ['c'],
  } satisfies StateMachineDefinition<string>

  it.each<[string, Partial<StateMachineDefinition<string>>, RegExp]>([
    ['no states', { states: [] }, /at least one state/],
    ['a state listed twice', { states: ['a', 'b', 'c', 'a'] }, /listed twice/],
    [
      'an initial state that is not listed',
      { initial: 'z' },
      /initial state z/,
    ],
    [
      'a terminal state that is not listed',
      { terminal: ['c', 'z'] },
      /terminal state z/,
    ],
    [
      'a terminal state listed twice',
      { terminal: ['c', 'c'] },
      /terminal state is listed twice/,
    ],
    [
      'a move from something that is not a state',
      { transitions: { a: ['b'], b: ['c'], z: ['a'] } },
      /start at z/,
    ],
    [
      'a move to something that is not a state',
      { transitions: { a: ['b', 'z'], b: ['c'] } },
      /a leads to z/,
    ],
    [
      'the same next state twice',
      { transitions: { a: ['b', 'b'], b: ['c'] } },
      /a lists a next state twice/,
    ],
    [
      'a terminal state with moves',
      { transitions: { a: ['b'], b: ['c'], c: ['a'] } },
      /c is terminal and still has moves/,
    ],
    [
      'a dead end that is not terminal',
      { transitions: { a: ['b', 'c'] } },
      /b has no moves and is not terminal/,
    ],
    [
      'a state whose only move is to itself',
      {
        states: ['a', 'b', 'stuck'],
        transitions: { a: ['b', 'stuck'], b: ['b'], stuck: ['stuck'] },
        terminal: [],
      },
      /b only leads to itself and is not terminal/,
    ],
    [
      'a state nothing leads to',
      {
        states: ['a', 'b', 'c', 'd'],
        transitions: { a: ['b'], b: ['c'], d: ['c'] },
      },
      /d cannot be reached from a/,
    ],
  ])('refuses %s', (_, patch, message) => {
    const attempt = () => defineStateMachine({ ...base, ...patch })
    expect(attempt).toThrow(StateMachineDefinitionError)
    expect(attempt).toThrow(message)
  })

  it('accepts a state that can stay where it is and can also leave', () => {
    const machine = defineStateMachine({
      states: ['open', 'filling', 'filled'],
      initial: 'open',
      // A partial fill keeps the order where it is. A last one ends it.
      transitions: { open: ['filling'], filling: ['filling', 'filled'] },
      terminal: ['filled'],
    })
    expect(machine.canTransition('filling', 'filling')).toBe(true)
    expect(machine.next('filling')).toEqual(['filling', 'filled'])
  })

  it('refuses a lone state that only loops, however it is declared', () => {
    expect(() =>
      defineStateMachine({
        states: ['spinning'],
        initial: 'spinning',
        transitions: { spinning: ['spinning'] },
        terminal: [],
      })
    ).toThrow(/spinning only leads to itself and is not terminal/)
  })

  it('names the machine in the error', () => {
    expect(() =>
      defineStateMachine({ ...base, name: 'order', initial: 'z' })
    ).toThrow(/^order: /)
  })
})

describe('a typo in a definition', () => {
  // The states come from `states` alone. A name that is not among them
  // is an error for the compiler, and still an error when it runs.
  const states = ['pending', 'settled', 'failed'] as const

  it('is flagged in the initial state', () => {
    expect(() =>
      defineStateMachine({
        states,
        // @ts-expect-error pendng is not one of the states
        initial: 'pendng',
        transitions: { pending: ['settled', 'failed'] },
        terminal: ['settled', 'failed'],
      })
    ).toThrow(/initial state pendng is not listed/)
  })

  it('is flagged in the target of a move', () => {
    expect(() =>
      defineStateMachine({
        states,
        initial: 'pending',
        // @ts-expect-error setled is not one of the states
        transitions: { pending: ['setled', 'failed'] },
        terminal: ['settled', 'failed'],
      })
    ).toThrow(/pending leads to setled/)
  })

  it('is flagged in the state a move starts at', () => {
    expect(() =>
      defineStateMachine({
        states,
        initial: 'pending',
        transitions: {
          pending: ['settled', 'failed'],
          // @ts-expect-error faild is not one of the states
          faild: ['pending'],
        },
        terminal: ['settled', 'failed'],
      })
    ).toThrow(/transitions start at faild/)
  })

  it('is flagged in a terminal state', () => {
    expect(() =>
      defineStateMachine({
        states,
        initial: 'pending',
        transitions: { pending: ['settled', 'failed'] },
        // @ts-expect-error faild is not one of the states
        terminal: ['settled', 'faild'],
      })
    ).toThrow(/terminal state faild is not listed/)
  })

  it('leaves the states of a sound machine as narrow as they were written', () => {
    const machine = defineStateMachine({
      states,
      initial: 'pending',
      transitions: { pending: ['settled', 'failed'] },
      terminal: ['settled', 'failed'],
    })
    // @ts-expect-error refunded is not a state of this machine
    expect(machine.canTransition('pending', 'refunded')).toBe(false)
    const next: readonly ('pending' | 'settled' | 'failed')[] =
      machine.next('pending')
    expect(next).toEqual(['settled', 'failed'])
  })
})

/**
 * A random machine that is sound by construction: states s0..sN, the
 * last `ends` of them terminal. The live states form a chain from s0,
 * and the last live state leads to every terminal one, so all can be
 * reached and every live state has a move to another state. A machine
 * of one state is that state, terminal.
 */
const machines = fc
  .record({
    size: fc.integer({ min: 1, max: 8 }),
    ends: fc.integer({ min: 0, max: 8 }),
    extra: fc.array(
      fc.tuple(fc.integer({ min: 0, max: 7 }), fc.integer({ min: 0, max: 7 })),
      { maxLength: 24 }
    ),
  })
  .map(({ size, ends, extra }) => {
    const states = Array.from({ length: size }, (_, index) => `s${index}`)
    const live = size === 1 ? 0 : size - Math.min(ends, size - 1)
    const targets = states.map(() => new Set<number>())
    for (let index = 0; index < live - 1; index += 1) {
      targets[index].add(index + 1)
    }
    for (let end = live; end < size; end += 1) {
      if (live > 0) targets[live - 1].add(end)
    }
    // With no terminal state the last one leads back to the first, so
    // it has a move to another state too
    if (live === size) targets[live - 1].add(0)
    // Any other move on top, a state to itself included
    for (const [from, to] of extra) {
      if (from < live && to < size) targets[from].add(to)
    }
    const transitions: Record<string, string[]> = {}
    for (let index = 0; index < live; index += 1) {
      transitions[states[index]] = [...targets[index]].map((to) => states[to])
    }
    return {
      states,
      initial: states[0],
      transitions,
      terminal: states.slice(live),
    }
  })

describe('any sound machine', () => {
  it('allows exactly the moves of its definition', () => {
    fc.assert(
      fc.property(machines, (definition) => {
        const machine = defineStateMachine(definition)
        for (const from of definition.states) {
          for (const to of definition.states) {
            const listed = (definition.transitions[from] ?? []).includes(to)
            expect(machine.canTransition(from, to)).toBe(listed)
            expect(machine.next(from).includes(to)).toBe(listed)
            if (listed) {
              expect(() => machine.assertTransition(from, to)).not.toThrow()
            } else {
              expect(() => machine.assertTransition(from, to)).toThrow(
                InvalidTransitionError
              )
            }
          }
        }
      })
    )
  })

  it('never leaves a terminal state, and always can leave any other', () => {
    fc.assert(
      fc.property(machines, (definition) => {
        const machine = defineStateMachine(definition)
        for (const state of definition.states) {
          expect(machine.isTerminal(state)).toBe(
            definition.terminal.includes(state)
          )
          expect(machine.next(state).length === 0).toBe(
            machine.isTerminal(state)
          )
          // Leaving means reaching another state, not staying put
          expect(machine.next(state).some((to) => to !== state)).toBe(
            !machine.isTerminal(state)
          )
        }
      })
    )
  })

  it('stays inside its states on any walk from the start', () => {
    fc.assert(
      fc.property(
        machines,
        fc.array(fc.nat(), { maxLength: 40 }),
        (definition, choices) => {
          const machine = defineStateMachine(definition)
          let state = machine.initial
          for (const choice of choices) {
            const options = machine.next(state)
            if (options.length === 0) {
              expect(machine.isTerminal(state)).toBe(true)
              break
            }
            const to = options[choice % options.length]
            machine.assertTransition(state, to)
            expect(machine.isState(to)).toBe(true)
            state = to
          }
        }
      )
    )
  })
})
