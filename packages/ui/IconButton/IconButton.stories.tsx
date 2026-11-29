import type { Meta, StoryObj } from '@storybook/react-vite'
import { Copy, MoreHorizontal, RefreshCw, Trash2, X } from 'lucide-react'

import { IconButton } from './IconButton'

const meta = {
  title: 'Components/IconButton',
  component: IconButton,
  parameters: { layout: 'centered' },
  args: { 'aria-label': 'More actions', children: <MoreHorizontal /> },
  argTypes: {
    variant: {
      control: 'select',
      options: ['primary', 'secondary', 'outline', 'ghost', 'danger'],
    },
    size: { control: 'inline-radio', options: ['sm', 'md', 'lg'] },
    shape: { control: 'inline-radio', options: ['square', 'circle'] },
  },
} satisfies Meta<typeof IconButton>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Variants: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <IconButton aria-label="Refresh" variant="primary">
        <RefreshCw />
      </IconButton>
      <IconButton aria-label="Copy" variant="secondary">
        <Copy />
      </IconButton>
      <IconButton aria-label="More actions" variant="outline">
        <MoreHorizontal />
      </IconButton>
      <IconButton aria-label="Close" variant="ghost">
        <X />
      </IconButton>
      <IconButton aria-label="Delete" variant="danger">
        <Trash2 />
      </IconButton>
    </div>
  ),
}

export const SizesAndShapes: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <IconButton aria-label="Close" variant="outline" size="sm">
        <X />
      </IconButton>
      <IconButton aria-label="Close" variant="outline" size="md">
        <X />
      </IconButton>
      <IconButton aria-label="Close" variant="outline" size="lg">
        <X />
      </IconButton>
      <IconButton aria-label="Close" variant="outline" size="md" shape="circle">
        <X />
      </IconButton>
    </div>
  ),
}

export const Loading: Story = {
  args: { loading: true, variant: 'outline', 'aria-label': 'Refreshing' },
}

export const Disabled: Story = {
  args: { disabled: true, variant: 'outline' },
}
