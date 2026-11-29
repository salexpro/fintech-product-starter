import type { Meta, StoryObj } from '@storybook/react-vite'
import { Info } from 'lucide-react'

import { Button } from '../Button'
import { IconButton } from '../IconButton'
import { InfoList, InfoRow } from '../InfoRow'
import { Popover, PopoverContent, PopoverTrigger } from './Popover'

const meta = {
  title: 'Components/Popover',
  component: Popover,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof Popover>

export default meta
type Story = StoryObj<typeof meta>

const FeeBreakdown = () => (
  <div className="flex flex-col gap-3">
    <p className="text-label">How the fee adds up</p>
    <InfoList>
      <InfoRow label="Network" value="0.40 USD" numeric />
      <InfoRow label="Acme" value="0.00 USD" numeric />
      <InfoRow label="Total fee" value="0.40 USD" numeric emphasis />
    </InfoList>
  </div>
)

export const Default: Story = {
  render: () => (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline">Fee details</Button>
      </PopoverTrigger>
      <PopoverContent>
        <FeeBreakdown />
      </PopoverContent>
    </Popover>
  ),
}

/** Open on load, as it looks on screen. */
export const Open: Story = {
  render: () => (
    <div className="flex h-64 items-start justify-center pt-4">
      <Popover defaultOpen>
        <PopoverTrigger asChild>
          <IconButton aria-label="Fee details" variant="outline" size="sm">
            <Info />
          </IconButton>
        </PopoverTrigger>
        <PopoverContent>
          <FeeBreakdown />
        </PopoverContent>
      </Popover>
    </div>
  ),
}
