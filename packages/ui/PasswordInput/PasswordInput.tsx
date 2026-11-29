'use client'

import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

import { useFieldControl } from '../Field'
import { IconButton } from '../IconButton'
import { Input, type InputProps } from '../Input'
import { cn } from '../lib/cn'

export type PasswordInputProps = Omit<InputProps, 'type' | 'trailing'>

/** A password input with a button that shows or hides the value. */
export function PasswordInput({
  size,
  wrapperClassName,
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false)
  // Input wires itself to the Field. The button needs the Field's
  // disabled too, or it could show the value of a disabled field. Only
  // disabled is taken: passing the rest on would add the Field's hint
  // and error ids a second time.
  const { disabled } = useFieldControl(props)

  return (
    <Input
      {...props}
      size={size}
      type={visible ? 'text' : 'password'}
      autoComplete={props.autoComplete ?? 'current-password'}
      spellCheck={false}
      wrapperClassName={cn('pr-1', wrapperClassName)}
      trailing={
        <IconButton
          aria-label="Show password"
          aria-pressed={visible}
          size="sm"
          className="text-fg-muted"
          disabled={disabled}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? <EyeOff /> : <Eye />}
        </IconButton>
      }
    />
  )
}
