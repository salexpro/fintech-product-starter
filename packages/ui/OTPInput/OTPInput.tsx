'use client'

import {
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type ComponentProps,
  type FocusEvent,
  type Ref,
} from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { useFieldControl } from '../Field'
import { cn } from '../lib/cn'

export const otpSlotVariants = cva(
  [
    // A box keeps its width until the row runs out of room, then all of
    // them narrow together: six boxes at full size are wider than the
    // step-up dialog's field on a 320 px phone
    'relative flex min-w-0 items-center justify-center rounded-control border border-border-strong bg-surface font-mono text-fg tabular-nums',
    'transition-[border-color,box-shadow] duration-(--duration-fast) ease-standard',
  ],
  {
    variants: {
      size: {
        md: 'h-11 w-10 text-body-lg',
        lg: 'h-14 w-12 text-h3',
      },
      active: {
        true: 'border-brand ring-3 ring-ring/25',
      },
      invalid: {
        true: 'border-danger-100',
      },
      disabled: {
        true: 'bg-surface-muted text-fg-disabled',
      },
    },
    compoundVariants: [
      {
        active: true,
        invalid: true,
        className: 'border-danger-100 ring-danger-100/25',
      },
    ],
    defaultVariants: {
      size: 'lg',
    },
  }
)

export interface OTPInputProps
  extends
    Omit<
      ComponentProps<'input'>,
      'value' | 'defaultValue' | 'onChange' | 'type' | 'size' | 'maxLength'
    >,
    Pick<VariantProps<typeof otpSlotVariants>, 'size'> {
  /** The digits typed so far. */
  value: string
  /** Called with digits only, never more than `length` of them. */
  onValueChange: (value: string) => void
  /** How many digits the code has. */
  length?: number
  /** Called once, when the last digit goes in. */
  onComplete?: (value: string) => void
  /** Classes for the outer box. className goes to the input element. */
  wrapperClassName?: string
  ref?: Ref<HTMLInputElement>
}

/** The digits of `text`, cut to `length`. */
export function sanitizeOtp(text: string, length: number): string {
  return text.replace(/\D/g, '').slice(0, length)
}

/**
 * A field for a one-time code, drawn as one box per digit.
 *
 * There is one real input under the boxes. That keeps what a single
 * text field gives for free: a label, paste, the code suggestion on
 * phones and password managers that fill codes. The boxes are a picture
 * of its value and are hidden from screen readers.
 *
 * Inside a Field it takes the label, hint and error like any other
 * control.
 */
export function OTPInput({
  value,
  onValueChange,
  length = 6,
  onComplete,
  size,
  className,
  wrapperClassName,
  onFocus,
  onBlur,
  onPaste,
  ...rest
}: OTPInputProps) {
  const props = useFieldControl(rest)
  const invalid =
    props['aria-invalid'] === true || props['aria-invalid'] === 'true'
  const [focused, setFocused] = useState(false)

  const digits = sanitizeOtp(value, length)
  // The box the next digit goes into. The last one once the code is full.
  const activeIndex = Math.min(digits.length, length - 1)

  const change = (next: string) => {
    if (next === digits) return
    onValueChange(next)
    if (next.length === length) onComplete?.(next)
  }

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    change(sanitizeOtp(event.currentTarget.value, length))
  }

  // A pasted code replaces what is there. It is read here, before the
  // browser cuts it to maxLength: "418 207" would lose its last digit
  // to the space.
  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = sanitizeOtp(event.clipboardData.getData('text'), length)
    event.preventDefault()
    if (pasted) change(pasted)
    onPaste?.(event)
  }

  const handleFocus = (event: FocusEvent<HTMLInputElement>) => {
    setFocused(true)
    // Typing continues at the end, wherever the click landed
    const end = event.currentTarget.value.length
    event.currentTarget.setSelectionRange(end, end)
    onFocus?.(event)
  }

  return (
    <div
      className={cn(
        'relative inline-flex w-fit max-w-full',
        props.disabled && 'cursor-not-allowed',
        wrapperClassName
      )}
    >
      <div aria-hidden className="flex min-w-0 gap-2">
        {Array.from({ length }, (_, index) => {
          const active = focused && !props.disabled && index === activeIndex
          return (
            <span
              key={index}
              data-slot
              data-active={active || undefined}
              className={otpSlotVariants({
                size,
                active,
                invalid,
                disabled: props.disabled,
              })}
            >
              {digits[index]}
              {/* The caret of the box the next digit goes into. It is
                  hidden on blur, not removed: a node removed while the
                  focus moves on makes a dialog's focus trap take the
                  focus back to the dialog itself, and Tab from this
                  field would never reach the buttons. */}
              {index === activeIndex && digits.length < length && (
                <span
                  data-caret
                  className={cn(
                    'h-1/2 w-px bg-fg motion-safe:animate-pulse',
                    !active && 'invisible'
                  )}
                />
              )}
            </span>
          )
        })}
      </div>
      <input
        {...props}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d*"
        maxLength={length}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        value={digits}
        onChange={handleChange}
        onPaste={handlePaste}
        onFocus={handleFocus}
        onBlur={(event) => {
          setFocused(false)
          onBlur?.(event)
        }}
        className={cn(
          // Over the boxes, see-through: the boxes show the value
          'absolute inset-0 size-full cursor-text rounded-control bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent disabled:cursor-not-allowed',
          className
        )}
      />
    </div>
  )
}
