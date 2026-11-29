'use client'

import {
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
  formatAmount,
  groupAmountInput,
  sanitizeAmount,
  truncateDecimals,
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
   * The amount as a plain decimal string, such as "1234.5". The field
   * shows it grouped ("1,234.5") but the value never holds separators.
   */
  value: string
  /** Called with the cleaned decimal string on every edit. */
  onValueChange: (value: string) => void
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

// Characters that are part of the value, as opposed to group separators
const isSignificant = (char: string) => /[\d.]/.test(char)

/** Where the caret lands in `text` after `count` significant characters. */
function caretAfter(text: string, count: number) {
  if (count <= 0) return 0
  let seen = 0
  for (let index = 0; index < text.length; index += 1) {
    if (isSignificant(text[index])) seen += 1
    if (seen === count) return index + 1
  }
  return text.length
}

/**
 * A field for money amounts. The value is a decimal string from the
 * first keystroke to the request body: digits are grouped as text and
 * extra decimals are cut, so nothing passes through the number type.
 * Validation (minimum, maximum, balance) belongs to the form; compare
 * with compareDecimals and pass the message to the Field around it.
 */
export function AmountInput({
  value,
  onValueChange,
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

  const display = groupAmountInput(value)

  useLayoutEffect(() => {
    const input = inputRef.current
    if (caret.current === null || !input) return
    const position = caretAfter(display, caret.current)
    caret.current = null
    if (document.activeElement === input) {
      input.setSelectionRange(position, position)
    }
  }, [display])

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const typed = input.value
    const next = sanitizeAmount(typed, maxDecimals)
    const before = typed.slice(0, input.selectionStart ?? typed.length)
    caret.current = sanitizeAmount(before, maxDecimals).length
    if (next === value) {
      // Nothing to report (a refused character, for example), but React
      // still resets the text, so the caret has to be restored by hand.
      const position = caretAfter(display, caret.current)
      caret.current = null
      input.value = display
      input.setSelectionRange(position, position)
      return
    }
    onValueChange(next)
  }

  const balance =
    available === undefined ? null : formatAmount(available, { minDecimals: 2 })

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
