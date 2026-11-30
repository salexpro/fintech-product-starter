/**
 * A state machine as data: the states a record can be in, where it
 * starts, which moves are allowed and where it ends.
 *
 * Each flow declares one (a transfer, an order, an identity check) and
 * asks it before every change of state. The moves are then in one
 * object a reviewer can read, and a move nobody declared is an error
 * instead of a row in an odd state.
 *
 *   const transfer = defineStateMachine({
 *     states: ['pending', 'settled', 'failed'],
 *     initial: 'pending',
 *     transitions: { pending: ['settled', 'failed'] },
 *     terminal: ['settled', 'failed'],
 *   })
 *   transfer.assertTransition(row.state, 'settled')
 *
 * A definition that contradicts itself throws when it is declared, so a
 * bad machine fails the build and the tests, not a request.
 */

/** The move from one state to another is not one the machine allows. */
export class InvalidTransitionError<
  State extends string = string,
> extends Error {
  override name = 'InvalidTransitionError'

  constructor(
    readonly from: State,
    readonly to: State,
    /** The name the machine was given, for the message. */
    readonly machine?: string
  ) {
    super(`${machine ? `${machine}: ` : ''}cannot go from ${from} to ${to}`)
  }
}

/** A definition that contradicts itself. Thrown by defineStateMachine. */
export class StateMachineDefinitionError extends Error {
  override name = 'StateMachineDefinitionError'
}

/**
 * The states are read from `states` and from nowhere else. The other
 * three fields are checked against that list, so a typo in one of them
 * is an error for the compiler and does not quietly add a state.
 */
export interface StateMachineDefinition<State extends string> {
  /** What the machine is for, such as `transfer`. Shown in errors. */
  name?: string
  /** Every state, each once. */
  states: readonly State[]
  /** The state a new record starts in. */
  initial: NoInfer<State>
  /**
   * The allowed moves: for each state, the states it can go to next. A
   * state that stays where it is on some event lists itself.
   */
  transitions: NoInfer<{ readonly [From in State]?: readonly State[] }>
  /** The states a record never leaves. They have no moves. */
  terminal: readonly NoInfer<State>[]
}

export interface StateMachine<State extends string> {
  readonly name: string | undefined
  readonly states: readonly State[]
  readonly initial: State
  readonly terminal: readonly State[]
  /** Whether a value, such as a column read from the database, is a state. */
  isState(value: unknown): value is State
  /** Whether the move is one the machine allows. */
  canTransition(from: State, to: State): boolean
  /** Throws InvalidTransitionError for a move the machine does not allow. */
  assertTransition(from: State, to: State): void
  /** Whether a record in this state never leaves it. */
  isTerminal(state: State): boolean
  /** The states a record in `from` can go to. Empty for a terminal state. */
  next(from: State): readonly State[]
}

export function defineStateMachine<const State extends string>(
  definition: StateMachineDefinition<State>
): StateMachine<State> {
  const { name, initial } = definition
  const states = [...definition.states]
  const terminal = [...definition.terminal]
  const known = new Set<string>(states)
  const ends = new Set<string>(terminal)

  const refuse = (message: string): never => {
    throw new StateMachineDefinitionError(
      `${name ? `${name}: ` : ''}${message}`
    )
  }

  if (states.length === 0) refuse('a machine needs at least one state')
  if (known.size !== states.length) refuse('a state is listed twice')
  if (!known.has(initial)) refuse(`the initial state ${initial} is not listed`)
  if (ends.size !== terminal.length) refuse('a terminal state is listed twice')
  for (const state of terminal) {
    if (!known.has(state)) refuse(`the terminal state ${state} is not listed`)
  }

  const moves = new Map<string, readonly State[]>()
  for (const [from, targets] of Object.entries(definition.transitions) as [
    string,
    readonly State[] | undefined,
  ][]) {
    if (!known.has(from)) refuse(`transitions start at ${from}, not a state`)
    const list = [...(targets ?? [])]
    for (const to of list) {
      if (!known.has(to)) refuse(`${from} leads to ${to}, which is not a state`)
    }
    if (new Set(list).size !== list.length) {
      refuse(`${from} lists a next state twice`)
    }
    moves.set(from, Object.freeze(list))
  }

  const none: readonly State[] = Object.freeze([])
  const nextOf = (from: string) => moves.get(from) ?? none

  for (const state of states) {
    const targets = nextOf(state)
    if (ends.has(state)) {
      if (targets.length > 0) {
        refuse(`${state} is terminal and still has moves`)
      }
      continue
    }
    // A state with no way out that is not declared terminal is either a
    // forgotten transition or a forgotten entry in `terminal`. Staying
    // where it is does not count as a way out: a record in a state that
    // only leads to itself never leaves it.
    if (targets.length === 0) {
      refuse(`${state} has no moves and is not terminal`)
    }
    if (targets.every((to) => to === state)) {
      refuse(`${state} only leads to itself and is not terminal`)
    }
  }

  // Every state can be reached from the start, or it is dead weight
  const reached = new Set<string>([initial])
  const queue: string[] = [initial]
  for (let state = queue.shift(); state !== undefined; state = queue.shift()) {
    for (const to of nextOf(state)) {
      if (!reached.has(to)) {
        reached.add(to)
        queue.push(to)
      }
    }
  }
  const unreachable = states.filter((state) => !reached.has(state))
  if (unreachable.length > 0) {
    refuse(`${unreachable.join(', ')} cannot be reached from ${initial}`)
  }

  const canTransition = (from: State, to: State) => nextOf(from).includes(to)

  return {
    name,
    states: Object.freeze(states),
    initial,
    terminal: Object.freeze(terminal),
    isState: (value): value is State =>
      typeof value === 'string' && known.has(value),
    canTransition,
    assertTransition(from, to) {
      if (!canTransition(from, to)) {
        throw new InvalidTransitionError(from, to, name)
      }
    },
    isTerminal: (state) => ends.has(state),
    next: (from) => nextOf(from),
  }
}
