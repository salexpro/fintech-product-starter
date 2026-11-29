import type { Meta, StoryObj } from '@storybook/react-vite'

import { Skeleton } from './Skeleton'

const meta = {
  title: 'Components/Skeleton',
  component: Skeleton,
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Skeleton>

export default meta
type Story = StoryObj<typeof meta>

export const Shapes: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      <Skeleton shape="text" />
      <Skeleton shape="text" className="w-2/3" />
      <Skeleton shape="block" className="h-24" />
      <Skeleton shape="circle" className="size-10" />
    </div>
  ),
}

/** Shaped like a list of transfers. */
export const TransferList: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-center gap-3">
          <Skeleton shape="circle" className="size-8" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton shape="text" className="w-1/2" />
            <Skeleton shape="text" className="h-3 w-1/3" />
          </div>
          <Skeleton shape="text" className="w-20" />
        </div>
      ))}
    </div>
  ),
}
