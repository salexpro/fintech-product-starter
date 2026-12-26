import 'server-only'

/**
 * Magic amounts: a way to ask a mock for an outcome that a real
 * provider produces only now and then, such as a returned transfer or
 * a failed check.
 *
 * A lane declares that an amount whose minor units end in certain
 * digits triggers a named outcome. Every other amount takes the normal
 * path. The declaration is one table per flow, so the edge cases are
 * listed in one place and the docs can print them.
 *
 *   const depositOutcomes = defineMagicAmounts([
 *     { endsWith: '13', outcome: 'returned', description: '...' },
 *     { endsWith: '66', outcome: 'held', description: '...' },
 *   ])
 *   depositOutcomes.outcomeOf(100_13n)   // 'returned'
 *   depositOutcomes.outcomeOf(100_00n)   // null
 *
 * The digits are of the minor units, so they depend on the asset. For
 * dollars '13' is an amount that ends in 13 cents. For an asset with
 * six decimals, pick digits a person can type, such as '130000' for an
 * amount that ends in .13.
 */
export interface MagicAmountRule<Outcome extends string> {
  /** The last digits of the amount in minor units. One to eighteen digits. */
  endsWith: string
  /** What the mock does for such an amount. */
  outcome: Outcome
  /** The same, in a sentence, for the table in the docs. */
  description: string
}

export interface MagicAmounts<Outcome extends string> {
  readonly rules: readonly MagicAmountRule<Outcome>[]
  /** The outcome an amount triggers, or null for an ordinary amount. */
  outcomeOf(amount: bigint): Outcome | null
  /** The rules as a Markdown table, to paste into the flow's docs. */
  toMarkdown(): string
}

/** A table of magic amounts that contradicts itself. Thrown at load. */
export class MagicAmountsError extends Error {
  override name = 'MagicAmountsError'
}

const DIGITS = /^\d{1,18}$/

export function defineMagicAmounts<const Outcome extends string>(
  rules: readonly MagicAmountRule<Outcome>[]
): MagicAmounts<Outcome> {
  const list = rules.map((rule) => Object.freeze({ ...rule }))

  for (const [index, rule] of list.entries()) {
    if (!DIGITS.test(rule.endsWith)) {
      throw new MagicAmountsError(
        `"${rule.endsWith}" is not one to eighteen digits`
      )
    }
    if (!rule.outcome || !rule.description) {
      throw new MagicAmountsError(
        `The rule for ${rule.endsWith} needs an outcome and a description`
      )
    }
    // An amount matches at most one rule, so the table reads without
    // an order: no ending may be the tail of another
    for (const other of list.slice(0, index)) {
      if (
        rule.endsWith.endsWith(other.endsWith) ||
        other.endsWith.endsWith(rule.endsWith)
      ) {
        throw new MagicAmountsError(
          `The endings ${other.endsWith} and ${rule.endsWith} overlap: an amount could match both`
        )
      }
    }
  }

  return {
    rules: Object.freeze(list),
    outcomeOf(amount) {
      const digits = (amount < 0n ? -amount : amount).toString()
      for (const rule of list) {
        // Padded, so that 5 minor units end in '05'
        if (
          digits.padStart(rule.endsWith.length, '0').endsWith(rule.endsWith)
        ) {
          return rule.outcome
        }
      }
      return null
    },
    toMarkdown() {
      const cell = (text: string) => text.replace(/[\\|]/g, '\\$&')
      return [
        '| Amount ends in | Outcome | What happens |',
        '| --- | --- | --- |',
        ...list.map(
          (rule) =>
            `| \`${rule.endsWith}\` | \`${cell(rule.outcome)}\` | ${cell(rule.description)} |`
        ),
      ].join('\n')
    },
  }
}
