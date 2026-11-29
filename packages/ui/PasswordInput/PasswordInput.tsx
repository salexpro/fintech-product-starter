'use client'

import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

import { IconButton } from '../IconButton'
import { Input, type InputProps } from '../Input'

export type PasswordInputProps = Omit<InputProps, 'type' | 'trailing'>

/** A password input with a button that shows or hides the value. */
export function PasswordInput({ size, ...props }: PasswordInputProps) {
  const [visible, setVisible] = useState(false)

  return (
    <Input
      {...props}
      size={size}
      type={visible ? 'text' : 'password'}
      autoComplete={props.autoComplete ?? 'current-password'}
      spellCheck={false}
      wrapperClassName="pr-1"
      trailing={
        <IconButton
          aria-label="Show password"
          aria-pressed={visible}
          size="sm"
          className="text-fg-muted"
          disabled={props.disabled}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? <EyeOff /> : <Eye />}
        </IconButton>
      }
    />
  )
}
