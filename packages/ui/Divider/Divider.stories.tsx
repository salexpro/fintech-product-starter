import type { Meta, StoryObj } from '@storybook/react-vite'

import { Divider } from './Divider'

const meta = {
  title: 'Components/Divider',
  component: Divider,
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Divider>

export default meta
type Story = StoryObj<typeof meta>

export const Horizontal: Story = {}

export const WithLabel: Story = { args: { label: 'or' } }

export const Vertical: Story = {
  render: () => (
    <div className="flex h-8 items-center gap-3 text-body-sm text-fg-muted">
      <span>Balances</span>
      <Divider orientation="vertical" />
      <span>Activity</span>
      <Divider orientation="vertical" />
      <span>Settings</span>
    </div>
  ),
}
