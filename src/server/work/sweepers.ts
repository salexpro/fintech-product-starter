import 'server-only'

import { conversionSweeper } from '~server/conversions/sweeper'
import type { Db } from '~server/db/client'
import { orderSweeper } from '~server/orders/sweeper'

export interface SweepContext {
  /**
   * The reading of the app's clock for this run. Pass it to providers
   * and mocks. To decide which rows are due, compare `next_attempt_at`
   * with `now()` in SQL instead, so that every instance agrees.
   */
  now: Date
  /**
   * How long this run may take. Check it between rows and stop starting
   * new ones when it is used up. Nothing interrupts a sweeper that
   * ignores it: it only takes the time of the ones after it.
   */
  budgetMs: number
}

export interface SweepResult {
  /** Rows this run moved along. */
  handled: number
}

/**
 * A sweeper picks up the rows of one flow that are due and moves each
 * one a step: asks a provider for the status of a submitted transfer,
 * gives up on a check that has waited too long.
 *
 * The outbox carries work that follows from a change ("this transfer
 * was created, submit it"). A sweeper carries work that follows from
 * time passing ("this transfer was submitted a while ago, ask again").
 * This phase polls providers, so every flow that waits for one has a
 * sweeper.
 *
 * What a sweeper has to do to be safe, since any number of runs may
 * overlap (a kick after a write, a status poll, the scheduled tick):
 *
 * - Claim rows with `FOR UPDATE SKIP LOCKED`, in a transaction per row
 *   or small batch, so two runs never handle the same row and never
 *   wait for each other:
 *
 *     SELECT id FROM transfers
 *      WHERE status = 'submitted' AND next_attempt_at <= now()
 *      ORDER BY next_attempt_at
 *      LIMIT 20
 *        FOR UPDATE SKIP LOCKED
 *
 * - Move the row and record the transition in that same transaction.
 * - On a failure that is worth another try, push `next_attempt_at` out
 *   (backoffDelayMs in src/domain/outbox/backoff.ts) and go on to the
 *   next row. A row's failure is the row's, not the sweeper's.
 * - Throw only when the sweeper itself cannot work. The run logs it,
 *   counts it and goes on with the other sweepers.
 * - Make provider calls idempotent, as outbox handlers do.
 */
export interface Sweeper {
  /** Dotted lowercase words, such as `transfers.settle`. One per sweeper. */
  name: string
  run(db: Db, context: SweepContext): Promise<SweepResult>
}

export interface SweeperRegistry {
  /** Adds a sweeper. Names are unique. */
  register(sweeper: Sweeper): SweeperRegistry
  get(name: string): Sweeper | undefined
  /** Every sweeper, in the order they were registered. */
  all(): Sweeper[]
}

const SWEEPER_NAME_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/

export function createSweeperRegistry(): SweeperRegistry {
  const byName = new Map<string, Sweeper>()
  const registry: SweeperRegistry = {
    register(sweeper) {
      if (
        sweeper.name.length > 96 ||
        !SWEEPER_NAME_PATTERN.test(sweeper.name)
      ) {
        throw new RangeError(
          'A sweeper name is dotted lowercase words, such as transfers.settle'
        )
      }
      if (byName.has(sweeper.name)) {
        throw new Error(`A sweeper named ${sweeper.name} is already registered`)
      }
      byName.set(sweeper.name, sweeper)
      return registry
    },
    get: (name) => byName.get(name),
    all: () => [...byName.values()],
  }
  return registry
}

/**
 * The sweepers the app runs. Each flow registers its own here, one
 * line each, next to its outbox handlers in src/server/outbox/handlers.ts:
 *
 *   export const sweepers = createSweeperRegistry()
 *     .register(transferSweeper)
 *     .register(orderSweeper)
 *
 * There are none yet. They arrive with the flows.
 */
export const sweepers = createSweeperRegistry()
  .register(orderSweeper)
  .register(conversionSweeper)
