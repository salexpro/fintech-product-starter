import 'server-only'

import type {
  TimelineDescription,
  TimelineEntry,
} from '~domain/shared/timeline'

import type { StateTransition } from './record'

/**
 * Turns the moves of a record into a timeline a person can read.
 *
 * The transitions log is written for the product and its staff. A row
 * holds the reason code, the detail of the move and who made it, and
 * some of that is not for the customer: the name of a screening rule,
 * the member of staff who released a hold, what a provider answered.
 *
 * So nothing of a row reaches the timeline by itself. For every move
 * the flow's `describe` says what to show, in the flow's own words:
 *
 * - It returns the public state of the step, a title, a tone and
 *   perhaps a description, and that is all the entry carries besides
 *   the id and the time. The state is the one the flow shows the
 *   person, never the row's `toState`: the product keeps states such as
 *   `held`, `parked` or `rejected` that a customer is not told.
 * - It returns null for a move the customer should not see at all,
 *   such as a retry or an internal hand-over. The row is then left out.
 *
 * Internal reasons, staff and provider details therefore never reach a
 * customer unless a flow's `describe` puts them into its words on
 * purpose. A new state that `describe` does not know yet should come
 * back null: an entry that is missing is better than one that leaks.
 *
 * The entries keep the order of the log, oldest first. Steps that have
 * not happened yet are not in the log. A flow that wants to show them
 * adds them after these, with the tone `upcoming`.
 */
export function toTimeline(
  transitions: readonly StateTransition[],
  describe: (transition: StateTransition) => TimelineDescription | null
): TimelineEntry[] {
  return transitions.flatMap((transition): TimelineEntry[] => {
    const described = describe(transition)
    if (described === null) return []
    // Field by field, so that whatever else `describe` handed back, or
    // the row holds, stays behind
    return [
      {
        id: String(transition.id),
        // The fallback goes once every flow gives its public state
        state: described.state ?? transition.toState,
        at: transition.createdAt.toISOString(),
        title: described.title,
        ...(described.description
          ? { description: described.description }
          : {}),
        tone: described.tone,
      },
    ]
  })
}
