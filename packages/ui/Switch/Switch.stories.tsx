import type { Meta, StoryObj } from '@storybook/react-vite'

import { Switch } from './Switch'

const meta = {
  title: 'Components/Switch',
  component: Switch,
  args: { label: 'Round up card purchases' },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Switch>

export default meta
type Story = StoryObj<typeof meta>

export const Off: Story = {}

export const On: Story = { args: { defaultChecked: true } }

export const WithDescription: Story = {
  args: {
    label: 'Two-step verification',
    description: 'Ask for a code from your authenticator app at sign-in.',
    defaultChecked: true,
  },
}

export const Disabled: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      <Switch label="Disabled, off" disabled />
      <Switch label="Disabled, on" disabled defaultChecked />
    </div>
  ),
}

export const Bare: Story = {
  args: { label: undefined, 'aria-label': 'Round up card purchases' },
}
