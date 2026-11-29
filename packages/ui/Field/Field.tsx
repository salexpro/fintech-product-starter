'use client'

import {
  createContext,
  useContext,
  useId,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { CircleAlert } from 'lucide-react'

import { Label } from '../Label'
import { cn } from '../lib/cn'

interface FieldContextValue {
  id: string
  describedBy?: string
  invalid: boolean
  required?: boolean
  disabled?: boolean
}

const FieldContext = createContext<FieldContextValue | null>(null)

interface ControlProps {
  id?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling'
  required?: boolean
  disabled?: boolean
}

/**
 * Wires a control to the Field around it: id for the label,
 * aria-describedby for the hint and error, aria-invalid, required and
 * disabled. Props passed to the control win over the Field's, except
 * id. The Field's label points at the Field's id, so an id of the
 * control's own would leave it without a label. Set it with the Field's
 * controlId instead.
 */
export function useFieldControl<T extends ControlProps>(props: T): T {
  const field = useContext(FieldContext)
  if (!field) return props
  const describedBy =
    [props['aria-describedby'], field.describedBy].filter(Boolean).join(' ') ||
    undefined
  return {
    ...props,
    id: field.id,
    'aria-describedby': describedBy,
    'aria-invalid': props['aria-invalid'] ?? (field.invalid || undefined),
    required: props.required ?? field.required,
    disabled: props.disabled ?? field.disabled,
  }
}

export interface FieldProps extends Omit<ComponentProps<'div'>, 'children'> {
  label?: ReactNode
  /** Help text under the control. */
  hint?: ReactNode
  /** Error message. Marks the control invalid. */
  error?: ReactNode
  required?: boolean
  disabled?: boolean
  /**
   * Id for the control. Generated when left out. Inside a Field, an id
   * passed to the control itself is ignored.
   */
  controlId?: string
  children: ReactNode
}

/** A label, a control, a hint and an error message, wired together. */
export function Field({
  label,
  hint,
  error,
  required,
  disabled,
  controlId,
  className,
  children,
  ...props
}: FieldProps) {
  const generatedId = useId()
  const id = controlId ?? `field${generatedId.replace(/:/g, '')}`
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined

  return (
    <FieldContext.Provider
      value={{
        id,
        describedBy: [hintId, errorId].filter(Boolean).join(' ') || undefined,
        invalid: Boolean(error),
        required,
        disabled,
      }}
    >
      <div className={cn('flex flex-col gap-1.5', className)} {...props}>
        {label && (
          <Label
            htmlFor={id}
            required={required}
            className={cn(disabled && 'text-fg-disabled')}
          >
            {label}
          </Label>
        )}
        {children}
        {hint && (
          <p id={hintId} className="text-caption text-fg-subtle">
            {hint}
          </p>
        )}
        {error && (
          <p
            id={errorId}
            className="flex items-start gap-1 text-caption text-danger-100"
          >
            <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            <span>{error}</span>
          </p>
        )}
      </div>
    </FieldContext.Provider>
  )
}
