import {
  buildJournal,
  reverseJournal,
  type Entry,
  type Journal,
} from '../journal'

/**
 * A posting template: a pure function from a business event to the
 * journal that records it. Every template comes with `revert`, which
 * builds the journal that undoes it from the same input.
 */
export interface Template<Input> {
  (input: Input): Journal
  /** The journal that undoes this one. Its kind ends in `.reverted`. */
  revert(input: Input): Journal
  readonly kind: string
}

export interface TemplateBody {
  reference: string
  entries: Entry[]
  memo?: string
}

export function defineTemplate<Input>(
  kind: string,
  body: (input: Input) => TemplateBody
): Template<Input> {
  const build = (input: Input) => buildJournal({ kind, ...body(input) })
  return Object.assign(build, {
    kind,
    revert: (input: Input) => reverseJournal(build(input)),
  })
}
