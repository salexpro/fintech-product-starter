/**
 * A timeline for people: the story of one record, such as a transfer,
 * as a short list of steps a customer can read.
 *
 * The tones are the ones the Timeline component of the UI kit draws.
 * The kit knows nothing about the app, so it keeps a list of its own,
 * and a test holds the two together.
 */
export const TIMELINE_TONES = [
  /** Finished, and it went well. */
  'done',
  /** Under way now. */
  'current',
  /** Not reached yet. */
  'upcoming',
  /** Finished, and it did not go through. */
  'failed',
  /** Waiting for someone: a review, a missing document. */
  'attention',
] as const
export type TimelineTone = (typeof TIMELINE_TONES)[number]

export function isTimelineTone(value: unknown): value is TimelineTone {
  return (
    typeof value === 'string' &&
    (TIMELINE_TONES as readonly string[]).includes(value)
  )
}

/** One step, as the API sends it. */
export interface TimelineEntry {
  /** Unique in the list. */
  id: string
  /**
   * The state the record entered at this step, as the person is shown
   * it: the flow's public state, never the one the product keeps.
   */
  state: string
  /** When, as an ISO date-time string. */
  at: string
  /** What happened, in words for the person whose record it is. */
  title: string
  description?: string
  tone: TimelineTone
}

/** What a flow says about one move of its record, for people to read. */
export interface TimelineDescription {
  /**
   * The public state of the step: the state the flow shows the person,
   * such as `in_review` for a held withdrawal or `failed` for a refused
   * one. Never the state the product keeps, which can say more than a
   * customer should read (`held`, `parked`, `rejected`).
   *
   * Optional only while the flows adopt it. It becomes required next.
   */
  state?: string
  title: string
  description?: string
  tone: TimelineTone
}
