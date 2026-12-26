import { UUID_PATTERN } from '../shared/uuid'

/**
 * What a member of staff types to find a customer: an id, a whole email
 * address, or the start of a name.
 */
export type CustomerSearch =
  | { by: 'id'; id: string }
  | { by: 'email'; email: string }
  /** The start of each part of a name, in any order. */
  | { by: 'name'; words: string[] }

/** Fewer letters find half the customers, and tell more than was asked. */
export const MIN_NAME_LETTERS = 3

/** The longest an address can be. */
export const MAX_CUSTOMER_SEARCH = 254

/** This many parts of a name find it. The rest of a longer one is left out. */
const MAX_WORDS = 6

export const CUSTOMER_SEARCH_HINT =
  'A whole email address, the start of a name, or a customer id.'

export const CUSTOMER_SEARCH_INVALID = `Type a whole email address, at least ${MIN_NAME_LETTERS} letters of a name, or a customer id.`

/**
 * Reads what was typed, or gives null when it is too little to look for.
 *
 * An address has to be whole. The start of one would list everybody at a
 * company, or show whether somebody has an account from a guess.
 */
export function readCustomerSearch(text: string): CustomerSearch | null {
  const typed = text.trim()
  if (typed.length > MAX_CUSTOMER_SEARCH) return null
  if (UUID_PATTERN.test(typed)) return { by: 'id', id: typed.toLowerCase() }
  if (typed.includes('@')) {
    return /^[^\s@]+@[^\s@]+$/.test(typed)
      ? { by: 'email', email: typed.toLowerCase() }
      : null
  }
  // Letters and digits alone. The rest, such as an apostrophe or a hyphen,
  // parts a name for Postgres too
  const words = typed.normalize('NFC').match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  if (words.join('').length < MIN_NAME_LETTERS) return null
  return { by: 'name', words: words.slice(0, MAX_WORDS) }
}
