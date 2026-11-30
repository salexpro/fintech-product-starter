import 'server-only'

/** A time budget, counted from the moment it was made. */
export interface Deadline {
  /** Whether the budget is used up. */
  expired(): boolean
  /** Milliseconds left. Never below zero. */
  remainingMs(): number
}

/**
 * Starts a budget of `budgetMs`. Background work checks it before each
 * unit of work, not during one: a row that has been started is finished.
 *
 *   const deadline = deadlineAfter(budgetMs)
 *   for (const row of due) {
 *     if (deadline.expired()) break
 *     await handle(row)
 *   }
 */
export function deadlineAfter(
  budgetMs: number,
  clock: () => number = Date.now
): Deadline {
  const end = clock() + Math.max(0, budgetMs)
  return {
    expired: () => clock() >= end,
    remainingMs: () => Math.max(0, end - clock()),
  }
}
