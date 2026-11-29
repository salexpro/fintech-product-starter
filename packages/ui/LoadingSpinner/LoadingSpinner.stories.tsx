import type { Meta, StoryObj } from '@storybook/react-vite'

import { LoadingSpinner } from './LoadingSpinner'

const meta = {
  title: 'Components/LoadingSpinner',
  component: LoadingSpinner,
  parameters: { layout: 'centered' },
  argTypes: {
    size: { control: 'inline-radio', options: ['sm', 'md', 'lg'] },
  },
} satisfies Meta<typeof LoadingSpinner>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-4 text-fg">
      <LoadingSpinner size="sm" />
      <LoadingSpinner size="md" />
      <LoadingSpinner size="lg" />
    </div>
  ),
}

export const InheritsColour: Story = {
  render: () => (
    <div className="flex items-center gap-4">
      <LoadingSpinner className="text-brand-fg" />
      <LoadingSpinner className="text-fg-muted" />
      <LoadingSpinner className="text-danger-100" />
    </div>
  ),
}
