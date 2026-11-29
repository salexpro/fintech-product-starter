import type { Meta, StoryObj } from '@storybook/react-vite'
import { SearchX } from 'lucide-react'

import { Button } from '../Button'
import { EmptyState } from './EmptyState'

const meta = {
  title: 'Components/EmptyState',
  component: EmptyState,
  args: {
    title: 'No transfers yet',
    description: 'Money you add or withdraw shows up here.',
  },
} satisfies Meta<typeof EmptyState>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const WithAction: Story = {
  args: { action: <Button size="sm">Add money</Button> },
}

export const NoResults: Story = {
  args: {
    icon: <SearchX />,
    title: 'No transfers match these filters',
    description: 'Try a wider date range or clear the status filter.',
    action: (
      <Button size="sm" variant="outline">
        Clear filters
      </Button>
    ),
  },
}

export const WithoutIcon: Story = { args: { icon: null } }
