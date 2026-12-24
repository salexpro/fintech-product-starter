import 'server-only'

import { approvalSweeper } from '~server/approvals/sweeper'
import { businessCheckSweeper } from '~server/business/sweeper'
import { conversionSweeper } from '~server/conversions/sweeper'
import type { Db } from '~server/db/client'
import { webhookSweeper } from '~server/integrations/sweeper'
import { ledgerSweeper } from '~server/ledger/sweeper'
import { onboardingCheckSweeper } from '~server/onboarding/sweeper'
import { orderSweeper } from '~server/orders/sweeper'
import { reconciliationSweeper } from '~server/reconciliation/sweeper'
import { registerTransferSweepers } from '~server/transfers/sweepers'
import { travelRuleSweeper } from '~server/travel-rule/sweeper'

export interface SweepContext {
  /**
   * The reading of the app's clock for this run. Use it for everything
   * the sweeper decides by time: which rows are due
   * (`lte(table.nextAttemptAt, now)`), whether a deadline has passed,
   * when to ask again, and what to hand to providers and mocks.
   *
   * One clock writes `next_attempt_at` and the same clock reads it. The
   * flow writes it from the app's clock, so comparing it with the
   * database's `now()` would mix two clocks, and a test that moves the
   * app's clock would not move the sweeper. Instances whose clocks
   * differ a little only ask a provider a little earlier or later. A
   * row is still claimed once, by FOR UPDATE SKIP LOCKED.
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
  /**
   * Rows past a deadline of the flow that this run had to leave for a
   * person, because an outbox event of theirs holds them back. Which one
   * does is up to the flow: any that is unfinished, or only a dead one,
   * when the outbox ends the row by itself otherwise. Zero when left out.
   */
  stuck?: number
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
 *   wait for each other.
 * - Leave a row alone while an outbox event of its record is
 *   unfinished, with noUnfinishedEvent (unfinished.ts). Every sweeper
 *   does this. The outbox holds the later events of a record behind
 *   one that is pending, retrying or dead, so a sweeper that appended
 *   anyway would queue one more event on every run, for nothing:
 *
 *     .where(and(
 *       eq(transfers.status, 'submitted'),
 *       lte(transfers.nextAttemptAt, context.now),
 *       noUnfinishedEvent('transfer', transfers.id),
 *     ))
 *     .orderBy(transfers.nextAttemptAt)
 *     .limit(20)
 *     .for('update', { skipLocked: true })
 *
 * - Keep a deadline the flow promises (an expiry, a give-up after some
 *   days) in the sweeper itself, not only in a handler. A handler does
 *   not run while the record's events are held, and the deadline must
 *   hold all the same. When the record is free, the sweeper applies it
 *   in its own transaction. When it is held back by an unfinished
 *   event, the sweeper leaves it for a person, appends nothing, and
 *   counts it in `stuck`: `not(noUnfinishedEvent(...))` finds those, or
 *   `hasDeadEvent(...)` when the event ends the row by itself.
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
  /**
   * Whether this app has work for it at all, for one that goes with a
   * setting. Without the setting it is no part of a run, not even in the
   * answer. Always when left out.
   */
  isNeeded?(): boolean
  run(db: Db, context: SweepContext): Promise<SweepResult>
}

export interface SweeperRegistry {
  /** Adds a sweeper. Names are unique. */
  register(sweeper: Sweeper): SweeperRegistry
  get(name: string): Sweeper | undefined
  /** Every sweeper that is needed, in the order they were registered. */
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
    all: () =>
      [...byName.values()].filter((sweeper) => sweeper.isNeeded?.() ?? true),
  }
  return registry
}

/**
 * The sweepers the app runs. Each flow registers its own here, one
 * line each, next to its outbox handlers in src/server/outbox/handlers.ts.
 */
export const sweepers = createSweeperRegistry()
  .register(onboardingCheckSweeper)
  .register(businessCheckSweeper)
  .register(orderSweeper)
  .register(conversionSweeper)

// Deposits and withdrawals: src/server/transfers/sweepers.ts
registerTransferSweepers(sweepers)
sweepers.register(travelRuleSweeper)

// The requests for a second person that nobody can approve any more
sweepers.register(approvalSweeper)

// TigerBeetle against its register, with the ledger in TigerBeetle. Before
// the bank, which is compared with the register
sweepers.register(ledgerSweeper)

// The ledger against the bank, once the transfers have moved
sweepers.register(reconciliationSweeper)

// Webhooks go last: they get what the money's work left of the run
sweepers.register(webhookSweeper)
