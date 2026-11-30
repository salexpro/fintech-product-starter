'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { CurrencyBadge, type CurrencyBadgeProps } from '../CurrencyBadge'
import { useFieldControl } from '../Field'
import {
  amountLocale,
  deleteAmount,
  finishAmount,
  formatAmount,
  formatAmountInput,
  isAmountInputValue,
  readPastedAmount,
  truncateDecimals,
  typeAmount,
} from '../lib/amount'
import { cn } from '../lib/cn'

export const amountInputVariants = cva(
  [
    'flex w-full items-center gap-3 rounded-control border border-border-strong bg-surface text-fg',
    'transition-[border-color,box-shadow] duration-(--duration-fast) ease-standard',
    'focus-within:border-brand focus-within:ring-3 focus-within:ring-ring/25',
  ],
  {
    variants: {
      size: {
        md: 'h-12 px-3 text-body-lg',
        lg: 'h-16 px-4 text-h3',
      },
      invalid: {
        true: 'border-danger-100 focus-within:border-danger-100 focus-within:ring-danger-100/25 motion-safe:animate-shake',
      },
      disabled: {
        true: 'cursor-not-allowed bg-surface-muted text-fg-disabled',
      },
    },
    defaultVariants: {
      size: 'lg',
    },
  }
)

export interface AmountInputProps
  extends
    Omit<
      ComponentProps<'input'>,
      'value' | 'defaultValue' | 'onChange' | 'type' | 'size' | 'ref'
    >,
    Pick<VariantProps<typeof amountInputVariants>, 'size'> {
  /**
   * The amount as a plain decimal string, such as "1234.5", with "." as
   * the point and no grouping. The field shows it grouped in `locale`
   * ("1,234.5", "1.234,5"). While someone types it can end in a point
   * ("12."), which the field drops when it loses focus. A form that can
   * submit before that, on Enter, should pass it through finishAmount.
   */
  value: string
  /** Called with the new decimal string on every edit. */
  onValueChange: (value: string) => void
  /**
   * BCP 47 locale for what the field and the balance show: the grouping
   * and the decimal mark. The digits stay 0 to 9. Defaults to en-US.
   * Typing does not depend on it: "," and "." both mean the point.
   */
  locale?: string
  /**
   * Called when the field refuses a paste, with the reason and the text.
   * `ambiguous`: one mark with three digits after it, such as "1,234",
   * which could be 1234 or 1.234. `invalid`: not an amount, or one with
   * words other than a currency, such as "$22.3K" or "50 cents".
   * `partial`: text other than digits pasted into part of the value.
   */
  onPasteRefused?: (reason: PasteRefusal, text: string) => void
  /** Asset code for the badge, such as USD. */
  currency: string
  /** Most decimals the asset allows. Extra digits are cut, not rounded. */
  maxDecimals: number
  /** Glyph and colour for the badge. */
  currencySymbol?: string
  currencyKind?: CurrencyBadgeProps['kind']
  /**
   * Spendable balance as a decimal string. Shows it under the field with
   * a Max button that fills it in.
   */
  available?: string
  /** Replaces the default text before the balance. */
  availableLabel?: ReactNode
  /** Classes for the outer block. className goes to the input element. */
  wrapperClassName?: string
  ref?: Ref<HTMLInputElement>
}

export type PasteRefusal = 'ambiguous' | 'invalid' | 'partial'

/**
 * Whether a character of the shown text stands for one of the value: a
 * digit or the decimal mark. Group marks do not.
 */
const isSignificant = (char: string, decimal: string) =>
  (char >= '0' && char <= '9') || char === decimal

/** Where the caret lands in `text` after `count` significant characters. */
function caretAfter(text: string, count: number, decimal: string) {
  if (count <= 0) return 0
  let seen = 0
  for (let index = 0; index < text.length; index += 1) {
    if (isSignificant(text[index], decimal)) seen += 1
    if (seen === count) return index + 1
  }
  return text.length
}

/** How many significant characters the first `length` of `text` holds. */
function countSignificant(text: string, length: number, decimal: string) {
  let count = 0
  for (let index = 0; index < length; index += 1) {
    if (isSignificant(text[index], decimal)) count += 1
  }
  return count
}

interface Edit {
  /** The text the edit put in. Empty for a deletion. */
  inserted: string
  /** The part of the value it replaced, in significant characters. */
  start: number
  end: number
}

/** The selection a native beforeinput event found, before the change. */
interface SelectedRange {
  /** The text the field held then. */
  text: string
  start: number
  end: number
  /** What the edit is, such as insertText or deleteContentForward. */
  inputType: string
}

/**
 * A deletion from a collapsed caret that took only the field's own group
 * marks would change nothing, and Delete would stay stuck before the
 * mark for ever. It takes the next digit in the key's direction instead:
 * Delete in "1|,234" removes the 2, Backspace in "1,|234" the 1. Without
 * beforeinput the key is not known, so such a deletion still changes
 * nothing and the caret goes back before the mark.
 */
function stepOverMarks(
  edit: Edit,
  selected: SelectedRange | null,
  removed: boolean,
  length: number
): Edit {
  if (
    !selected ||
    !removed ||
    selected.start !== selected.end ||
    edit.inserted !== '' ||
    edit.start !== edit.end
  ) {
    return edit
  }
  if (selected.inputType === 'deleteContentForward' && edit.end < length) {
    return { ...edit, end: edit.end + 1 }
  }
  if (selected.inputType === 'deleteContentBackward' && edit.start > 0) {
    return { ...edit, start: edit.start - 1 }
  }
  return edit
}

/**
 * The edit, when the browser replaced the selected range of `before`
 * with new text to give `after`. That is the case for typing, a paste, a
 * drop and a deletion of a selection. Returns null when the texts do not
 * fit that range, as for a deletion from a collapsed caret.
 */
function editOfSelection(
  before: string,
  after: string,
  { start, end }: SelectedRange,
  decimal: string
): Edit | null {
  const insertedEnd = after.length - (before.length - end)
  if (
    insertedEnd < start ||
    after.slice(0, start) !== before.slice(0, start) ||
    after.slice(insertedEnd) !== before.slice(end)
  ) {
    return null
  }
  return {
    inserted: after.slice(start, insertedEnd),
    start: countSignificant(before, start, decimal),
    end: countSignificant(before, end, decimal),
  }
}

/**
 * The edit worked out from the texts alone, for a browser or test that
 * fires no beforeinput, and for a deletion from a collapsed caret.
 * `before` is the text the field showed, `after` the text in it now and
 * `caret` the caret after the edit; the text after the caret is what the
 * edit left alone. It cannot see where a replaced selection began: text
 * that starts like the selection it replaced looks like an insertion
 * after those characters. A deletion is always found exactly.
 */
function compareTexts(
  before: string,
  after: string,
  caret: number,
  decimal: string
): Edit {
  let suffix = after.length - caret
  if (
    suffix < 0 ||
    suffix > before.length ||
    before.slice(before.length - suffix) !== after.slice(caret)
  ) {
    // The caret does not mark the edit, so take the longest common end
    suffix = 0
    while (
      suffix < before.length &&
      suffix < after.length &&
      before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
    ) {
      suffix += 1
    }
  }
  const limit = Math.min(after.length, before.length) - suffix
  let prefix = 0
  while (prefix < limit && before[prefix] === after[prefix]) prefix += 1
  return {
    inserted: after.slice(prefix, after.length - suffix),
    start: countSignificant(before, prefix, decimal),
    end: countSignificant(before, before.length - suffix, decimal),
  }
}

type Outcome =
  { value: string } | { value: null; refusal?: PasteRefusal; text?: string }

/**
 * The value after an edit. One character is typing, more is a paste,
 * a drop or autofill. A paste that replaces every significant character
 * of the value, or goes into an empty field, is read as an amount in any
 * common style; into part of the value it may only be digits.
 */
function applyEdit(
  value: string,
  { inserted, start, end }: Edit,
  maxDecimals: number,
  currency: string
): Outcome {
  if (inserted === '') return { value: deleteAmount(value, start, end) }
  // One character, counted in code points so an emoji is typing too
  if ([...inserted].length === 1) {
    return { value: typeAmount(value, start, end, inserted, maxDecimals) }
  }
  if (start === 0 && end === value.length) {
    const pasted = readPastedAmount(inserted, maxDecimals, { currency })
    return pasted.ok
      ? { value: pasted.value }
      : { value: null, refusal: pasted.reason, text: inserted }
  }
  if (/^\d+$/.test(inserted)) {
    return { value: typeAmount(value, start, end, inserted, maxDecimals) }
  }
  return { value: null, refusal: 'partial', text: inserted }
}

/**
 * Where the caret goes, in characters of the new value, after the whole
 * text was read anew. What came after the caret stays at the end of the
 * value: its digits, and the point when the decimal mark was there.
 * Decimals cut to the asset come off the end first. It finds the decimal
 * mark the way readPastedAmount does, so it holds for any text that was
 * read as an amount.
 */
function caretFromEnd(text: string, caret: number, next: string) {
  const digits = (part: string) => part.replace(/\D/g, '').length
  const lastPoint = text.lastIndexOf('.')
  const lastComma = text.lastIndexOf(',')
  const last = lastPoint > lastComma ? lastPoint : lastComma
  const mark = last !== -1 && text.indexOf(text[last]) === last ? last : -1
  const point = next.indexOf('.')
  const kept = point === -1 ? 0 : next.length - point - 1
  const cut = mark === -1 ? 0 : digits(text.slice(mark + 1)) - kept
  let after = digits(text.slice(caret))
  // The cut decimals are the last digits of the text
  after -= cut < after ? cut : after
  if (point !== -1 && mark >= caret) after += 1
  return next.length > after ? next.length - after : 0
}

const isPartialRefusal = (outcome: Outcome) =>
  outcome.value === null && outcome.refusal === 'partial'

/** The whole text of the field read as a paste, or null if it is not one. */
function readAnew(text: string, maxDecimals: number, currency: string) {
  const read = readPastedAmount(text, maxDecimals, { currency })
  return read.ok ? read.value : null
}

/**
 * A field for money amounts. The value is a decimal string from the
 * first keystroke to the request body, so nothing passes through the
 * number type.
 *
 * - A typed "," or "." is the decimal point, whatever the locale, so a
 *   phone keypad with either key works. A typed mark is never taken as
 *   grouping; the field groups the digits itself.
 * - That rule has a price. Someone who types a thousands separator by
 *   hand gets a decimal point: with six decimals, "1,000" typed in en-US
 *   is the value 1, shown as "1.000", while the same text pasted is
 *   refused as ambiguous. The amount can only come out smaller, never
 *   larger, and the field shows the point at once. So set `locale` to
 *   the reader's, for the point to read as one, and show the amount
 *   again in full before money moves.
 * - A second point, a digit past `maxDecimals` and any other character
 *   are refused. Digits already typed are never cut.
 * - A paste over the whole value may be in any common style, such as
 *   "1.234,56" or "1 234,56". One that could be read two ways, such as
 *   "1,234", is refused and reported through `onPasteRefused`.
 * - On blur a trailing point is dropped: "12." becomes "12".
 *
 * Validation (minimum, maximum, balance) belongs to the form; compare
 * with compareDecimals and pass the message to the Field around it.
 */
export function AmountInput({
  value,
  onValueChange,
  locale,
  onPasteRefused,
  currency,
  maxDecimals,
  currencySymbol,
  currencyKind,
  available,
  availableLabel = 'Available:',
  size,
  className,
  wrapperClassName,
  placeholder = '0',
  ref,
  ...rest
}: AmountInputProps) {
  const props = useFieldControl(rest)
  const invalid =
    props['aria-invalid'] === true || props['aria-invalid'] === 'true'

  const inputRef = useRef<HTMLInputElement | null>(null)
  // Significant characters left of the caret after the last edit. Grouping
  // changes the text under the caret, so it is put back after each render.
  const caret = useRef<number | null>(null)
  // The selection the browser is about to replace, from beforeinput
  const selection = useRef<SelectedRange | null>(null)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    // The native event, which fires before the text changes and while
    // the selection still marks what the edit replaces. React's
    // onBeforeInput is a different, older event without that guarantee.
    const record = (event: InputEvent) => {
      const found: SelectedRange = {
        text: input.value,
        start: input.selectionStart ?? input.value.length,
        end: input.selectionEnd ?? input.value.length,
        inputType: event.inputType,
      }
      selection.current = found
      // The input event follows in the same task. If it never comes,
      // the record must not be applied to a later edit.
      setTimeout(() => {
        if (selection.current === found) selection.current = null
      }, 0)
    }
    input.addEventListener('beforeinput', record)
    return () => input.removeEventListener('beforeinput', record)
  }, [])

  const { decimal } = amountLocale(locale)
  const display = formatAmountInput(value, locale)

  useLayoutEffect(() => {
    const input = inputRef.current
    if (caret.current === null || !input) return
    const position = caretAfter(display, caret.current, decimal)
    caret.current = null
    if (document.activeElement === input) {
      input.setSelectionRange(position, position)
    }
  }, [display, decimal])

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const text = input.value
    const selected = selection.current
    selection.current = null
    const known =
      selected?.text === display
        ? editOfSelection(display, text, selected, decimal)
        : null
    const edit = stepOverMarks(
      known ??
        compareTexts(display, text, input.selectionEnd ?? text.length, decimal),
      selected,
      text.length < display.length,
      value.length
    )
    // A value the field did not make, such as "1,234" from the parent,
    // cannot be mapped to what is shown, so the whole text is read anew
    const ownValue = isAmountInputValue(value)
    let outcome: Outcome = ownValue
      ? applyEdit(value, edit, maxDecimals, currency)
      : { value: readAnew(text, maxDecimals, currency) }
    // Without beforeinput the comparison cannot tell a value that was
    // replaced by text starting like it from an insertion into it. The
    // text now in the field is all there is to go on, so it is read
    // whole. The paste rules refuse anything that reads two ways.
    let readWhole = false
    if (ownValue && !known && isPartialRefusal(outcome)) {
      const whole = readPastedAmount(text, maxDecimals, { currency })
      outcome = whole.ok
        ? { value: whole.value }
        : { value: null, refusal: whole.reason, text }
      readWhole = whole.ok
    }

    if (outcome.value === null || outcome.value === value) {
      // Nothing to report (a refused character, for example), but React
      // still resets the text, so the caret has to be restored by hand.
      const position = caretAfter(display, edit.start, decimal)
      input.value = display
      input.setSelectionRange(position, position)
      if (outcome.value === null && outcome.refusal) {
        onPasteRefused?.(outcome.refusal, outcome.text ?? '')
      }
      return
    }
    // The characters after the edit are kept, so the caret goes before
    // them. A text read anew keeps what was after the caret at its end.
    // When the browser gives no caret, it goes to the end.
    caret.current =
      ownValue && !readWhole
        ? Math.max(0, outcome.value.length - (value.length - edit.end))
        : caretFromEnd(text, input.selectionEnd ?? text.length, outcome.value)
    onValueChange(outcome.value)
  }

  const balance =
    available === undefined
      ? null
      : formatAmount(available, { minDecimals: 2, locale })

  return (
    <div className={cn('flex flex-col gap-1.5', wrapperClassName)}>
      <div
        className={cn(
          amountInputVariants({ size, invalid, disabled: props.disabled })
        )}
      >
        <input
          {...props}
          ref={(node) => {
            inputRef.current = node
            if (typeof ref === 'function') ref(node)
            else if (ref) ref.current = node
          }}
          type="text"
          inputMode={maxDecimals > 0 ? 'decimal' : 'numeric'}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={display}
          onChange={handleChange}
          onBlur={(event) => {
            const finished = finishAmount(value)
            if (finished !== value) onValueChange(finished)
            props.onBlur?.(event)
          }}
          className={cn(
            'h-full min-w-0 flex-1 bg-transparent tabular-nums outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed',
            className
          )}
        />
        <CurrencyBadge
          code={currency}
          symbol={currencySymbol}
          kind={currencyKind}
          size={size === 'md' ? 'sm' : 'md'}
        />
      </div>
      {balance && available !== undefined && (
        <p className="flex items-center gap-2 text-caption text-fg-muted">
          <span>
            {availableLabel}{' '}
            <span className="text-fg tabular-nums">
              {balance.sign < 0 ? '\u2212' : ''}
              {balance.digits} {currency}
            </span>
          </span>
          <button
            type="button"
            disabled={props.disabled || balance.sign <= 0}
            onClick={() => {
              onValueChange(truncateDecimals(available, maxDecimals))
              inputRef.current?.focus()
            }}
            className="cursor-pointer rounded-sm font-medium text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:text-fg-disabled disabled:no-underline"
          >
            Max
          </button>
        </p>
      )}
    </div>
  )
}
