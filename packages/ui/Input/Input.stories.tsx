import type { Meta, StoryObj } from '@storybook/react-vite'
import { Mail, Search } from 'lucide-react'

import { Field } from '../Field'
import { Input } from './Input'

const meta = {
  title: 'Components/Input',
  component: Input,
  args: { placeholder: 'name@example.com', 'aria-label': 'Email' },
  argTypes: {
    size: { control: 'inline-radio', options: ['sm', 'md', 'lg'] },
  },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Input>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Sizes: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <Input size="sm" aria-label="Small" placeholder="Small" />
      <Input size="md" aria-label="Medium" placeholder="Medium" />
      <Input size="lg" aria-label="Large" placeholder="Large" />
    </div>
  ),
}

export const WithAdornments: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <Input
        aria-label="Search transfers"
        placeholder="Search transfers"
        leading={<Search aria-hidden />}
      />
      <Input
        aria-label="Email"
        type="email"
        placeholder="name@example.com"
        leading={<Mail aria-hidden />}
      />
      <Input
        aria-label="Amount"
        inputMode="decimal"
        placeholder="0.00"
        className="text-right tabular-nums"
        leading={<span className="text-fg-muted">$</span>}
        trailing={<span className="text-fg-muted">USD</span>}
      />
    </div>
  ),
}

export const InAField: Story = {
  render: () => (
    <Field label="Email" hint="We send receipts here." required>
      <Input type="email" placeholder="name@example.com" />
    </Field>
  ),
}

export const Invalid: Story = {
  render: () => (
    <Field label="Email" error="Enter an email address like name@example.com">
      <Input type="email" defaultValue="name@" />
    </Field>
  ),
}

export const Disabled: Story = {
  render: () => (
    <Field label="Account number" disabled>
      <Input defaultValue="000123456789" />
    </Field>
  ),
}

export const ReadOnly: Story = {
  render: () => (
    <Field label="Reference">
      <Input readOnly defaultValue="TRF-7Q2K-91XD" className="font-mono" />
    </Field>
  ),
}
