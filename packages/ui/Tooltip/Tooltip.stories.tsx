import type { Meta, StoryObj } from '@storybook/react-vite'
import { Copy } from 'lucide-react'

import { Button } from '../Button'
import { IconButton } from '../IconButton'
import { Tooltip } from './Tooltip'

const meta = {
  title: 'Components/Tooltip',
  component: Tooltip,
  parameters: { layout: 'centered' },
  args: {
    content: 'Copy the reference',
    children: (
      <IconButton aria-label="Copy reference" variant="outline">
        <Copy />
      </IconButton>
    ),
  },
} satisfies Meta<typeof Tooltip>

export default meta
type Story = StoryObj<typeof meta>

/** Hover or focus the button. */
export const Default: Story = {}

/** Open on load, as it looks on screen. */
export const Open: Story = {
  args: {
    defaultOpen: true,
    content: 'Settles in 1 to 3 business days',
    children: <Button variant="outline">Standard transfer</Button>,
  },
  decorators: [
    (Story) => (
      <div className="pt-12">
        <Story />
      </div>
    ),
  ],
}

export const Sides: Story = {
  render: () => (
    <div className="grid grid-cols-2 gap-x-24 gap-y-16 p-12">
      {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
        <Tooltip key={side} content={`On the ${side}`} side={side} defaultOpen>
          <Button variant="outline" size="sm">
            {side}
          </Button>
        </Tooltip>
      ))}
    </div>
  ),
}
