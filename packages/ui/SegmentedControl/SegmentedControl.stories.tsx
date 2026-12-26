import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'

import {
  SegmentedControl,
  type SegmentedControlProps,
} from './SegmentedControl'

const ranges = [
  { value: '1D', label: '1D', name: '1 day' },
  { value: '1W', label: '1W', name: '1 week' },
  { value: '1M', label: '1M', name: '1 month' },
  { value: '3M', label: '3M', name: '3 months' },
] as const

/** The choice is the caller's to keep. */
function Demo({ value, ...props }: SegmentedControlProps<string>) {
  const [picked, setPicked] = useState(value)
  return (
    <SegmentedControl {...props} value={picked} onValueChange={setPicked} />
  )
}

const meta = {
  title: 'Components/SegmentedControl',
  component: SegmentedControl,
  args: {
    'aria-label': 'How far back the chart goes',
    value: '1W',
    onValueChange: () => {},
    options: ranges,
  },
  render: (args) => <Demo {...args} />,
} satisfies Meta<typeof SegmentedControl<string>>

export default meta
type Story = StoryObj<typeof meta>

/** The arrow keys move the choice. "1W" is read out as "1W, 1 week". */
export const Default: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
}

/** Words need no other name. */
export const Words: Story = {
  args: {
    'aria-label': 'Which orders',
    value: 'open',
    options: [
      { value: 'open', label: 'Open' },
      { value: 'done', label: 'Done' },
      { value: 'all', label: 'All' },
    ],
  },
}

/** As wide as its place, with every choice the same width. */
export const FullWidth: Story = {
  args: { className: 'flex w-full' },
  decorators: [
    (Story) => (
      <div className="max-w-xs">
        <Story />
      </div>
    ),
  ],
}

export const Disabled: Story = { args: { disabled: true } }
