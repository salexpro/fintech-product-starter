import type { Meta, StoryObj } from '@storybook/react-vite'
import { Sparkles } from 'lucide-react'

import { Badge } from './Badge'

const meta = {
  title: 'Components/Badge',
  component: Badge,
  parameters: { layout: 'centered' },
  args: { children: 'Coming soon' },
  argTypes: {
    tone: {
      control: 'select',
      options: [
        'neutral',
        'brand',
        'accent',
        'success',
        'warning',
        'danger',
        'info',
        'outline',
      ],
    },
    size: { control: 'inline-radio', options: ['sm', 'md'] },
  },
} satisfies Meta<typeof Badge>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Tones: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone="neutral">Neutral</Badge>
      <Badge tone="brand">Brand</Badge>
      <Badge tone="accent">Accent</Badge>
      <Badge tone="success">Success</Badge>
      <Badge tone="warning">Warning</Badge>
      <Badge tone="danger">Danger</Badge>
      <Badge tone="info">Info</Badge>
      <Badge tone="outline">Outline</Badge>
    </div>
  ),
}

export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-2">
      <Badge size="sm">Small</Badge>
      <Badge size="md">Medium</Badge>
    </div>
  ),
}

export const WithIcon: Story = {
  render: () => (
    <Badge tone="accent">
      <Sparkles aria-hidden />
      New
    </Badge>
  ),
}

export const Count: Story = {
  render: () => (
    <Badge tone="brand" size="sm" aria-label="3 transfers need review">
      3
    </Badge>
  ),
}
