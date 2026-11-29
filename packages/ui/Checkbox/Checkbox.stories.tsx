import type { Meta, StoryObj } from '@storybook/react-vite'

import { Checkbox } from './Checkbox'

const meta = {
  title: 'Components/Checkbox',
  component: Checkbox,
  args: { label: 'Email me when a transfer settles' },
} satisfies Meta<typeof Checkbox>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Checked: Story = { args: { defaultChecked: true } }

export const Indeterminate: Story = {
  args: { checked: 'indeterminate', label: 'Select all transfers' },
}

export const WithDescription: Story = {
  args: {
    label: 'I confirm the details are correct',
    description: 'Transfers to a new account cannot be reversed.',
  },
}

export const Invalid: Story = {
  args: {
    label: 'I accept the account terms',
    'aria-invalid': true,
  },
}

export const Disabled: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <Checkbox label="Disabled" disabled />
      <Checkbox label="Disabled and checked" disabled defaultChecked />
    </div>
  ),
}

/** Without a visible label, an aria-label names it. */
export const Bare: Story = {
  args: { label: undefined, 'aria-label': 'Select transfer' },
}
