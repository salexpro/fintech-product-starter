import type { Meta, StoryObj } from '@storybook/react-vite'

import { Input } from '../Input'
import { Field } from './Field'

const meta = {
  title: 'Components/Field',
  component: Field,
  args: { label: 'Legal name', children: null },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Field>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: (args) => (
    <Field {...args}>
      <Input placeholder="As it appears on your ID" />
    </Field>
  ),
}

export const WithHint: Story = {
  render: () => (
    <Field
      label="Legal name"
      hint="Use the name on your passport or ID card."
      required
    >
      <Input />
    </Field>
  ),
}

export const WithError: Story = {
  render: () => (
    <Field
      label="Routing number"
      hint="Nine digits, on the bottom left of a cheque."
      error="Routing numbers have nine digits"
      required
    >
      <Input defaultValue="12345" inputMode="numeric" />
    </Field>
  ),
}

export const Disabled: Story = {
  render: () => (
    <Field label="Country" hint="Contact support to change it." disabled>
      <Input defaultValue="United States" />
    </Field>
  ),
}
