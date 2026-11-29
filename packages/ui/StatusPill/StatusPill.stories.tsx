import type { Meta, StoryObj } from '@storybook/react-vite'

import { STATUS_PILL_STATUSES, StatusPill } from './StatusPill'

const meta = {
  title: 'Components/StatusPill',
  component: StatusPill,
  parameters: { layout: 'centered' },
  args: { status: 'processing' },
  argTypes: {
    status: { control: 'select', options: STATUS_PILL_STATUSES },
  },
} satisfies Meta<typeof StatusPill>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const AllStatuses: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [
        { suffix: ' (light)', globals: { theme: 'light' } },
      ],
    },
  },
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      {STATUS_PILL_STATUSES.map((status) => (
        <StatusPill key={status} status={status} />
      ))}
    </div>
  ),
}

/** A failed deposit that the bank sent back. */
export const CustomLabel: Story = {
  args: { status: 'failed', label: 'Returned' },
}
