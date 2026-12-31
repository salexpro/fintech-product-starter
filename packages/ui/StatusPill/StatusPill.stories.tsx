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
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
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

/** In a list: what is where it should be is plain words, the rest stands out. */
export const QuietInAList: Story = {
  render: () => (
    <ul className="flex flex-col gap-3">
      {(['settled', 'settled', 'failed', 'settled'] as const).map(
        (status, index) => (
          <li key={index} className="flex">
            <StatusPill quiet status={status} />
          </li>
        )
      )}
    </ul>
  ),
}
