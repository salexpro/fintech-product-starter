import type { PasteRefusal } from '@acme/ui'

/** Longest pasted text quoted back; anything longer is "that". */
const QUOTE_MAX = 20

/**
 * Why an amount field refused a paste, for the field's error and the
 * screen's live region. A refused paste changes nothing in the field,
 * so without a word the person cannot tell it happened.
 */
export function pasteRefusalMessage(
  reason: PasteRefusal,
  text: string
): string {
  const quoted = text.length > 0 && text.length <= QUOTE_MAX ? text : 'that'
  switch (reason) {
    case 'ambiguous':
      return `Nothing was pasted: ${quoted} could be read two ways. Type the amount instead.`
    case 'invalid':
      return 'Nothing was pasted: that is not an amount. Type the amount instead.'
    case 'partial':
      return 'Nothing was pasted: only digits and one decimal point can go into part of an amount.'
  }
}
