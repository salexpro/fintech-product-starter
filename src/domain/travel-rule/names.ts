/** The longest name, in characters, as IVMS101 allows one (Max100Text). */
export const PARTY_NAME_MAX = 100

/**
 * Words that name nobody. People type them to get past a form. A list
 * like this needs a look now and then: add what turns up.
 */
const MEANINGLESS = new Set([
  'a friend',
  'an other',
  'anonymous',
  'customer',
  'friend',
  'me',
  'my customer',
  'my friend',
  'myself',
  'n a',
  'na',
  'name',
  'no name',
  'nobody',
  'none',
  'not known',
  'recipient',
  'self',
  'somebody',
  'someone',
  'test',
  'test test',
  'unknown',
])

/** Titles that need a name after them. */
const TITLES = new Set([
  'dr',
  'miss',
  'mr',
  'mrs',
  'ms',
  'mx',
  'prof',
  'sir',
  'madam',
])

const NAME = /^\p{L}[\p{L}\p{M} .'’-]*$/u

export type PersonNameCheck =
  { ok: true; name: string } | { ok: false; message: string }

const refuse = (message: string): PersonNameCheck => ({ ok: false, message })

/**
 * Whether a text can be the name of a person, and the form it is kept
 * in. It refuses what is empty or says nothing: one letter over and
 * over, letters in the order of the alphabet, a title with no name, and
 * words such as "unknown". It cannot tell a made-up name from a real
 * one. The message never repeats what was typed.
 */
export function checkPersonName(text: string): PersonNameCheck {
  const name = text.trim().replace(/\s+/g, ' ')
  if (name === '') return refuse('Enter their full name.')
  if ([...name].length > PARTY_NAME_MAX) {
    return refuse(`A name is at most ${PARTY_NAME_MAX} characters.`)
  }
  if (!NAME.test(name)) {
    return refuse("Use letters, spaces and . ' - only.")
  }
  const words = name
    .toLowerCase()
    .split(/[^\p{L}\p{M}]+/u)
    .filter((word) => word !== '')
  const letters = [...words.join('')]
  const saysNothing =
    letters.length < 2 ||
    new Set(letters).size === 1 ||
    (letters.length > 3 &&
      'abcdefghijklmnopqrstuvwxyz'.includes(words.join(''))) ||
    MEANINGLESS.has(words.join(' ')) ||
    words.every((word) => TITLES.has(word))
  return saysNothing
    ? refuse('Enter their real full name.')
    : { ok: true, name }
}

/** Shorter words of a name are left: they are in too many other words. */
const SHORTEST_PART = 3

/**
 * A copy of a value with `names` taken out of its text, whatever the
 * case: each whole name, and each word of one that stands on its own.
 * For what a provider says back. A vendor can repeat a name it was sent,
 * and its words end up in logs and in tables that cannot be edited.
 */
export function withoutNames<T>(value: T, names: readonly string[]): T {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const whole = names.map((name) => name.trim()).filter((name) => name !== '')
  if (whole.length === 0) return value
  const parts = whole
    .flatMap((name) => name.split(/[^\p{L}\p{M}]+/u))
    .filter((part) => [...part].length >= SHORTEST_PART)
    .map((part) => `(?<![\\p{L}\\p{M}])${escape(part)}(?![\\p{L}\\p{M}])`)
  const pattern = new RegExp([...whole.map(escape), ...parts].join('|'), 'giu')
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return item.replace(pattern, '[name]')
    if (Array.isArray(item)) return item.map(walk)
    if (typeof item === 'object' && item !== null) {
      return Object.fromEntries(
        Object.entries(item).map(([key, inner]) => [key, walk(inner)])
      )
    }
    return item
  }
  return walk(value) as T
}
