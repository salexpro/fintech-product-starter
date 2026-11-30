import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import { Field } from '../Field'
import { OTPInput, type OTPInputProps } from './OTPInput'

const meta = {
  title: 'Components/OTPInput',
  component: OTPInput,
  args: { value: '', onValueChange: () => undefined, length: 6 },
  argTypes: {
    size: { control: 'inline-radio', options: ['md', 'lg'] },
    length: { control: { type: 'number', min: 4, max: 8 } },
  },
} satisfies Meta<typeof OTPInput>

export default meta
type Story = StoryObj<typeof meta>

/** Holds the value, so the story can be typed into. */
function Code({
  value: initial,
  label = 'Authenticator code',
  hint,
  error,
  disabled,
  ...props
}: Partial<OTPInputProps> & {
  label?: string
  hint?: string
  error?: string
}) {
  const [value, setValue] = useState(initial ?? '')
  return (
    <Field label={label} hint={hint} error={error} disabled={disabled}>
      <OTPInput {...props} value={value} onValueChange={setValue} />
    </Field>
  )
}

export const Empty: Story = {
  render: (args) => (
    <Code {...args} hint="The 6-digit code from your authenticator app." />
  ),
}

/** Every state side by side. */
export const States: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
  render: (args) => (
    <div className="flex flex-col gap-6">
      <Code {...args} label="Empty" />
      <Code {...args} label="Half typed" value="418" />
      <Code {...args} label="Complete" value="418207" />
      <Code
        {...args}
        label="Wrong code"
        value="418207"
        error="That code is not right. Check the app and try again."
      />
      <Code {...args} label="Disabled" value="418" disabled />
    </div>
  ),
}

export const Medium: Story = {
  args: { size: 'md' },
  render: (args) => <Code {...args} value="4182" />,
}

/** Some codes have four digits, or eight. */
export const FourDigits: Story = {
  args: { length: 4 },
  render: (args) => <Code {...args} label="Card PIN check" value="12" />,
}

/**
 * In the width the step-up dialog gives its field on a 320 px phone. The
 * boxes narrow together and the row never scrolls sideways.
 */
export const NarrowColumn: Story = {
  render: (args) => (
    <div className="w-60 border border-dashed border-border p-0">
      <Code {...args} value="418207" />
    </div>
  ),
}
