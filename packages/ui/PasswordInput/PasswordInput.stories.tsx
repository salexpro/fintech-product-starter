import type { Meta, StoryObj } from '@storybook/react-vite'

import { Field } from '../Field'
import { PasswordInput } from './PasswordInput'

const meta = {
  title: 'Components/PasswordInput',
  component: PasswordInput,
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PasswordInput>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: () => (
    <Field label="Password">
      <PasswordInput defaultValue="correct horse battery" />
    </Field>
  ),
}

export const NewPassword: Story = {
  render: () => (
    <Field label="New password" hint="At least 12 characters." required>
      <PasswordInput autoComplete="new-password" />
    </Field>
  ),
}

export const Invalid: Story = {
  render: () => (
    <Field label="Password" error="That password is too short">
      <PasswordInput defaultValue="short" />
    </Field>
  ),
}

export const Disabled: Story = {
  render: () => (
    <Field label="Password" disabled>
      <PasswordInput defaultValue="correct horse battery" />
    </Field>
  ),
}
