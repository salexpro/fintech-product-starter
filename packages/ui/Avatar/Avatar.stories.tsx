import type { Meta, StoryObj } from '@storybook/react-vite'

import { Avatar } from './Avatar'

const meta = {
  title: 'Components/Avatar',
  component: Avatar,
  parameters: { layout: 'centered' },
  args: { name: 'Jordan Lee' },
  argTypes: {
    size: { control: 'inline-radio', options: ['sm', 'md', 'lg'] },
  },
} satisfies Meta<typeof Avatar>

export default meta
type Story = StoryObj<typeof meta>

export const Initials: Story = {}

export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <Avatar name="Riley Chen" size="sm" />
      <Avatar name="Riley Chen" size="md" />
      <Avatar name="Riley Chen" size="lg" />
    </div>
  ),
}

/** Falls back to initials when the image cannot load. */
export const BrokenImage: Story = {
  args: { name: 'Sam Patel', src: '/missing-avatar.png', size: 'lg' },
}
