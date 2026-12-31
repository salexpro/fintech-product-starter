import { houseRuleLabel } from './rules'

/**
 * What ops reads of a hold's details, through an allow list of codes
 * and plain facts.
 *
 * A hold keeps what the house rules and the screening provider found
 * (`details`, src/server/compliance/check.ts). The provider's part is
 * whatever its adapter passed on, and can hold what the provider said
 * in its own words (`providerReason`) or the text of a call that failed
 * (`message`): an account number, a name, a reason it gave about a
 * person. Those stay in the database and the log. The screen gets:
 *
 * - `rule` and `limit`: the house rule that held it and its limit;
 * - under `provider`: `outcome` and `error` as codes, what `matched` as
 *   a word, the kind of `list`, a `score` and the name it is `listedAs`,
 *   and each of its `hits` as a list and a score.
 *
 * Anything else, at any depth, is left out.
 */

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/
const WORD = /^[a-z][a-z0-9_]{0,63}$/
const NUMBER_TEXT = /^-?\d{1,12}(\.\d{1,12})?$/

type Plain = string | number

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const matching = (pattern: RegExp) => (value: unknown) =>
  typeof value === 'string' && pattern.test(value) ? value : undefined

const code = matching(CODE)
const word = matching(WORD)

/** A short line of text, such as the name of a list entry. */
const shortText = (value: unknown, length = 120) =>
  typeof value === 'string' && value.trim() !== ''
    ? value.trim().slice(0, length)
    : undefined

/** A number, or a number written as text, such as "0.91". */
const score = (value: unknown): Plain | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? value
    : matching(NUMBER_TEXT)(value)

/** Only the keys whose value passed, in the order given. */
function kept<T>(entries: [string, T | undefined][]): Record<string, T> {
  return Object.fromEntries(
    entries.filter((entry): entry is [string, T] => entry[1] !== undefined)
  )
}

function providerFinding(value: unknown) {
  if (!isRecord(value)) return undefined
  const hits = Array.isArray(value.hits)
    ? value.hits.filter(isRecord).map((hit) =>
        kept<Plain>([
          ['list', shortText(hit.list)],
          ['score', score(hit.score)],
        ])
      )
    : undefined
  return kept<unknown>([
    ['outcome', word(value.outcome)],
    ['error', code(value.error)],
    ['matched', word(value.matched)],
    ['list', watchListLabel(value.list) === null ? undefined : value.list],
    ['score', score(value.score)],
    ['listedAs', shortText(value.listedAs)],
    ['hits', hits && hits.length > 0 ? hits : undefined],
  ])
}

/** What a provider matched, in words. */
const PROVIDER_MATCH_LABELS = {
  counterparty: 'The wallet or bank account on the other side',
  magic_amount: 'An amount the mock provider always holds',
} as const

/** The words for what a provider matched, or null for one it does not know. */
export function providerMatchLabel(matched: string): string | null {
  return Object.hasOwn(PROVIDER_MATCH_LABELS, matched)
    ? PROVIDER_MATCH_LABELS[matched as keyof typeof PROVIDER_MATCH_LABELS]
    : null
}

/** The kinds of watch list, in words. */
const WATCH_LIST_LABELS = {
  sanctions: 'Sanctions list',
  law_enforcement: 'Law enforcement list',
  fraud_reports: 'Fraud reports',
} as const
export type WatchList = keyof typeof WATCH_LIST_LABELS

/** The words for a kind of list, or null for one this does not know. */
export const watchListLabel = (list: unknown): string | null =>
  typeof list === 'string' && Object.hasOwn(WATCH_LIST_LABELS, list)
    ? WATCH_LIST_LABELS[list as WatchList]
    : null

/** The details of a hold as ops may read them. */
export function holdDetailsForOps(details: unknown): Record<string, unknown> {
  if (!isRecord(details)) return {}
  const rule =
    typeof details.rule === 'string' && houseRuleLabel(details.rule) !== null
      ? details.rule
      : undefined
  return kept<unknown>([
    ['rule', rule],
    ['limit', matching(NUMBER_TEXT)(details.limit)],
    ['provider', providerFinding(details.provider)],
  ])
}
